use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Value};

use crate::knowledge_graph::{read_asset_file_safe, SAFE_TEXT_EXTENSIONS};
use crate::library::{Asset, LibraryScan};
use crate::package_crawler::is_unity_kind_ext;
use crate::paths;
use crate::state::AppState;
use crate::time::now_iso;

pub const PROTOCOL_VERSION: &str = "2025-06-18";
pub const MAX_EXPORTS: usize = 200;
pub const AGENT_TTL_MS: i64 = 10 * 60 * 1000;
const DEFAULT_LIMIT: usize = 20;
const MAX_LIMIT: usize = 50;
const MAX_EXPORT_FILES: usize = 2000;
const MAX_RECORDED_FILES: usize = 200;
const MAX_COPY_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const IGNORED_MARKERS: &[&str] = &[".assetvault-ignore", ".nomedia", ".DS_Store", "Thumbs.db", ".polyvault"];

#[derive(Debug)]
pub struct AgentError {
    pub message: String,
    #[allow(dead_code)]
    pub code: &'static str,
}

impl AgentError {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: "invalid_request",
        }
    }

    fn coded(message: impl Into<String>, code: &'static str) -> Self {
        Self {
            message: message.into(),
            code,
        }
    }
}

#[derive(Clone, Debug)]
pub struct AgentSession {
    pub id: String,
    pub name: String,
    pub version: String,
    pub connected_at: i64,
    pub last_seen_at: i64,
    pub calls: u64,
    pub last_tool: String,
    pub tools: HashMap<String, u64>,
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn norm(p: &Path) -> String {
    paths::key(p).replace('\\', "/").to_lowercase()
}

pub fn within_text(target: &Path, root: &Path) -> bool {
    let t = norm(target);
    let r = norm(root);
    t == r || t.starts_with(&format!("{}/", r.trim_end_matches('/')))
}

fn protected_roots() -> Vec<PathBuf> {
    ["WINDIR", "SystemRoot", "ProgramFiles", "ProgramFiles(x86)"]
        .iter()
        .filter_map(|key| std::env::var(key).ok())
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .collect()
}

pub fn assert_destination(raw: Option<&Value>, libraries: &[String]) -> Result<PathBuf, AgentError> {
    let Some(text) = raw.and_then(Value::as_str).map(str::trim) else {
        return Err(AgentError::new("destination is required"));
    };
    if text.is_empty() {
        return Err(AgentError::new("destination is required"));
    }
    if !Path::new(text).is_absolute() {
        return Err(AgentError::new("destination must be an absolute path"));
    }
    let resolved = paths::resolve(text);
    if resolved.parent().is_none() {
        return Err(AgentError::new("destination cannot be a filesystem root"));
    }
    for root in protected_roots() {
        if within_text(&resolved, &root) {
            return Err(AgentError::new("destination is a protected system folder"));
        }
    }
    for lib in libraries {
        if within_text(&resolved, Path::new(lib)) {
            return Err(AgentError::new("destination is inside a Poly Vault library"));
        }
    }
    Ok(resolved)
}

pub fn sanitize_subfolder(raw: Option<&Value>) -> Result<PathBuf, AgentError> {
    let Some(value) = raw else {
        return Ok(PathBuf::new());
    };
    if value.is_null() {
        return Ok(PathBuf::new());
    }
    let Some(text) = value.as_str() else {
        return Err(AgentError::new("subfolder must be a string"));
    };
    if text.is_empty() {
        return Ok(PathBuf::new());
    }
    if text.starts_with('/') || text.starts_with('\\') || Path::new(text).is_absolute() {
        return Err(AgentError::new("subfolder must be relative"));
    }
    let mut out = PathBuf::new();
    for part in text.split(['\\', '/']) {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return Err(AgentError::new("subfolder cannot escape the destination"));
        }
        out.push(part);
    }
    Ok(out)
}

fn walk_files(root: &Path, out: &mut Vec<PathBuf>) {
    if out.len() >= MAX_EXPORT_FILES {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_EXPORT_FILES {
            break;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if IGNORED_MARKERS.contains(&name.as_str()) {
            continue;
        }
        let full = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            walk_files(&full, out);
        } else if kind.is_file() {
            out.push(full);
        }
    }
}

fn collect_sources(asset: &Asset) -> Vec<(PathBuf, String)> {
    let importables: Vec<(PathBuf, String)> = asset
        .importables
        .iter()
        .filter(|item| !item.path.is_empty() && Path::new(&item.path).is_file())
        .map(|item| {
            let rel = if item.rel.is_empty() {
                Path::new(&item.path)
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default()
            } else {
                item.rel.clone()
            };
            (PathBuf::from(&item.path), rel)
        })
        .collect();
    if !importables.is_empty() {
        return importables;
    }

    let folder = PathBuf::from(&asset.folder);
    let mut files = Vec::new();
    walk_files(&folder, &mut files);
    files
        .into_iter()
        .map(|full| {
            let rel = full
                .strip_prefix(&folder)
                .map(paths::to_forward_slashes)
                .unwrap_or_default();
            (full, rel)
        })
        .collect()
}

fn asset_summary(asset: &Asset, library: &LibraryScan) -> Value {
    let mut out = json!({
        "nodeId": format!("asset:{}", asset.id),
        "assetId": asset.id,
        "name": asset.name,
        "libraryId": asset.library_id,
        "libraryName": library.name,
        "kind": asset.kind,
        "kinds": asset.kinds,
        "tags": asset.tags,
        "importable": asset.importable,
        "fileCount": asset.file_count,
        "sizeBytes": asset.size_bytes,
        "folder": asset.folder,
        "description": asset.description,
    });
    if !asset.contained_kinds.is_empty() {
        out["containedKinds"] = json!(asset.contained_kinds);
    }
    if !asset.contained_kind_counts.is_empty() {
        out["containedKindCounts"] = json!(asset.contained_kind_counts);
    }
    if !asset.render_pipelines.is_empty() {
        out["renderPipelines"] = json!(asset.render_pipelines);
    }
    if let Some(summary) = &asset.package_summary {
        out["entryCount"] = json!(summary.entry_count);
        if !summary.top_folders.is_empty() {
            out["topFolders"] = json!(summary
                .top_folders
                .iter()
                .take(5)
                .collect::<Vec<_>>());
        }
    }
    out
}

fn split_search_tokens(raw: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut prev_lower = false;

    for ch in raw.chars() {
        if !ch.is_ascii_alphanumeric() {
            if !current.is_empty() {
                tokens.push(current.to_ascii_lowercase());
                current.clear();
            }
            prev_lower = false;
            continue;
        }
        if prev_lower && ch.is_ascii_uppercase() && !current.is_empty() {
            tokens.push(current.to_ascii_lowercase());
            current.clear();
        }
        current.push(ch);
        prev_lower = ch.is_ascii_lowercase();
    }
    if !current.is_empty() {
        tokens.push(current.to_ascii_lowercase());
    }
    tokens
}

fn singularize(token: &str) -> String {
    if token.len() > 4 && token.ends_with("ies") {
        return format!("{}y", &token[..token.len() - 3]);
    }
    if token.len() > 4 && token.ends_with("es") && !token.ends_with("ses") {
        return token[..token.len() - 2].to_string();
    }
    if token.len() > 3 && token.ends_with('s') && !token.ends_with("ss") {
        return token[..token.len() - 1].to_string();
    }
    token.to_string()
}

fn token_variants(token: &str) -> Vec<String> {
    let base = singularize(token);
    let mut out = vec![token.to_string()];
    if base != token {
        out.push(base.clone());
    }
    let aliases: &[&str] = match base.as_str() {
        "car" | "truck" | "vehicle" => &["car", "vehicle", "truck"],
        "tree" | "plant" | "foliage" | "vegetation" => &["tree", "plant", "foliage", "vegetation"],
        "sfx" | "sound" | "audio" | "music" => &["sfx", "sound", "audio", "music"],
        "vfx" | "particle" | "effect" | "fx" => &["vfx", "particle", "effect"],
        "model" | "mesh" | "3d" => &["model", "mesh"],
        "gun" | "weapon" | "sword" => &["gun", "weapon", "sword"],
        "ui" | "hud" | "interface" => &["ui", "hud", "interface"],
        _ => &[],
    };
    for a in aliases {
        if !out.iter().any(|x| x == a) {
            out.push((*a).to_string());
        }
    }
    out
}

fn text_matches_variants(haystack: &str, variants: &[String]) -> bool {
    variants.iter().any(|v| haystack.contains(v))
}

struct SearchMatch {
    score: i32,
    matched_terms: Vec<String>,
    matched_files: Vec<String>,
}

fn score_asset_query(
    asset: &Asset,
    internal_paths: &[String],
    query: Option<&str>,
) -> Option<SearchMatch> {
    let Some(raw) = query.map(str::trim).filter(|q| !q.is_empty()) else {
        return Some(SearchMatch {
            score: 1,
            matched_terms: Vec::new(),
            matched_files: Vec::new(),
        });
    };

    let needle = raw.to_ascii_lowercase();
    let mut query_tokens = split_search_tokens(raw);
    if query_tokens.is_empty() {
        query_tokens.push(needle.clone());
    }
    query_tokens.dedup();

    let name_lower = asset.name.to_ascii_lowercase();
    let display_name_lower = asset
        .package_summary
        .as_ref()
        .and_then(|s| s.unity_info.as_ref())
        .map(|u| u.display_name.to_ascii_lowercase())
        .unwrap_or_default();
    let tags_lower = asset.tags.join(" ").to_ascii_lowercase();
    let meta_lower = format!(
        "{} {} {} {} {}",
        asset.category,
        asset.rel_path,
        asset.kind,
        asset.kinds.join(" "),
        asset.contained_kinds.join(" ")
    )
    .to_ascii_lowercase();
    let pipelines_lower = asset.render_pipelines.join(" ").to_ascii_lowercase();
    let desc_lower = format!(
        "{} {} {}",
        asset.description,
        asset
            .package_summary
            .as_ref()
            .and_then(|s| s.unity_info.as_ref())
            .map(|u| format!("{} {}", u.description, u.keywords.join(" ")))
            .unwrap_or_default(),
        asset
            .package_summary
            .as_ref()
            .map(|s| s.readme_excerpt.as_str())
            .unwrap_or("")
    )
    .to_ascii_lowercase();

    let mut score = 0i32;
    if name_lower == needle || (!display_name_lower.is_empty() && display_name_lower == needle) {
        score += 200;
    } else if name_lower.contains(&needle)
        || (!display_name_lower.is_empty() && display_name_lower.contains(&needle))
    {
        score += 90;
    }

    let mut matched_terms = Vec::new();
    let mut file_hits: HashMap<String, i32> = HashMap::new();

    for token in &query_tokens {
        let variants = token_variants(token);
        let mut token_hit = false;

        if text_matches_variants(&name_lower, &variants)
            || text_matches_variants(&display_name_lower, &variants)
        {
            score += 24;
            token_hit = true;
        }
        if text_matches_variants(&tags_lower, &variants) {
            score += 18;
            token_hit = true;
        }
        if text_matches_variants(&meta_lower, &variants)
            || text_matches_variants(&pipelines_lower, &variants)
        {
            score += 14;
            token_hit = true;
        }
        if text_matches_variants(&desc_lower, &variants) {
            score += 10;
            token_hit = true;
        }

        let mut internal_match_count = 0usize;
        for path in internal_paths {
            let lower = path.to_ascii_lowercase();
            if text_matches_variants(&lower, &variants) {
                internal_match_count += 1;
                *file_hits.entry(path.clone()).or_insert(0) += 1;
                token_hit = true;
            }
        }
        for imp in &asset.importables {
            let lower = format!("{} {}", imp.name, imp.rel).to_ascii_lowercase();
            if text_matches_variants(&lower, &variants) {
                internal_match_count += 1;
                *file_hits.entry(imp.rel.clone()).or_insert(0) += 1;
                token_hit = true;
            }
        }
        if internal_match_count > 0 {
            score += 12 + (internal_match_count.min(10) as i32);
        }

        if token_hit {
            matched_terms.push(token.clone());
        }
    }

    let min_required = if query_tokens.len() <= 2 {
        query_tokens.len()
    } else {
        query_tokens.len().div_ceil(2).max(2)
    };
    if matched_terms.len() < min_required {
        return None;
    }

    if matched_terms.len() == query_tokens.len() {
        score += 100;
    }

    let mut ranked_files: Vec<(String, i32)> = file_hits.into_iter().collect();
    ranked_files.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let matched_files: Vec<String> = ranked_files.into_iter().take(5).map(|(p, _)| p).collect();

    Some(SearchMatch {
        score,
        matched_terms,
        matched_files,
    })
}

fn arg_str<'a>(args: &'a Value, name: &str) -> Option<&'a str> {
    args.get(name).and_then(Value::as_str).map(str::trim)
}

pub fn resolve_asset<'a>(
    libraries: &'a [LibraryScan],
    args: &Value,
) -> Result<(&'a Asset, &'a LibraryScan), AgentError> {
    let library_id = arg_str(args, "libraryId").filter(|s| !s.is_empty());
    let scoped: Vec<(&Asset, &LibraryScan)> = libraries
        .iter()
        .filter(|lib| library_id.map(|id| lib.id == id).unwrap_or(true))
        .flat_map(|lib| lib.assets.iter().map(move |asset| (asset, lib)))
        .collect();

    if scoped.is_empty() {
        if library_id.is_some() {
            return Err(AgentError::coded("unknown libraryId", "not_found"));
        }
        return Err(AgentError::coded(
            "no assets indexed yet - add a library in Poly Vault",
            "not_found",
        ));
    }

    if let Some(id) = arg_str(args, "assetId").filter(|s| !s.is_empty()) {
        return scoped
            .iter()
            .find(|(asset, _)| asset.id == id)
            .map(|(asset, lib)| (*asset, *lib))
            .ok_or_else(|| AgentError::coded(format!("unknown assetId: {id}"), "not_found"));
    }

    let Some(name) = arg_str(args, "name").filter(|s| !s.is_empty()) else {
        return Err(AgentError::new("provide assetId or name"));
    };
    let needle = name.to_lowercase();
    let exact: Vec<&(&Asset, &LibraryScan)> = scoped
        .iter()
        .filter(|(asset, _)| asset.name.to_lowercase() == needle)
        .collect();
    if exact.len() == 1 {
        return Ok((exact[0].0, exact[0].1));
    }
    if exact.len() > 1 {
        let ids: Vec<&str> = exact.iter().map(|(asset, _)| asset.id.as_str()).collect();
        return Err(AgentError::coded(
            format!(
                "asset name \"{name}\" is ambiguous - pass assetId or libraryId (matches: {})",
                ids.join(", ")
            ),
            "ambiguous",
        ));
    }

    let partial: Vec<&(&Asset, &LibraryScan)> = scoped
        .iter()
        .filter(|(asset, _)| asset.name.to_lowercase().contains(&needle))
        .collect();
    if partial.len() == 1 {
        return Ok((partial[0].0, partial[0].1));
    }
    if partial.len() > 1 {
        let matches: Vec<String> = partial
            .iter()
            .take(5)
            .map(|(asset, _)| format!("{} [{}]", asset.name, asset.id))
            .collect();
        return Err(AgentError::coded(
            format!(
                "no exact asset named \"{name}\" - narrow it down (matches: {})",
                matches.join(", ")
            ),
            "ambiguous",
        ));
    }
    Err(AgentError::coded(
        format!("no asset found for \"{name}\""),
        "not_found",
    ))
}

fn clamp_limit(args: &Value) -> usize {
    let n = args.get("limit").and_then(Value::as_u64).unwrap_or(0) as usize;
    if n == 0 {
        return DEFAULT_LIMIT;
    }
    n.min(MAX_LIMIT)
}

fn tool_result(payload: Value) -> Value {
    let text = serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".into());
    json!({
        "content": [{ "type": "text", "text": text }],
        "structuredContent": payload,
    })
}

fn rpc_result(id: &Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn rpc_error(id: &Value, code: i64, message: impl Into<String>) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message.into() } })
}

pub fn tools_json() -> Vec<Value> {
    vec![
        json!({
            "name": "poly_vault_list_libraries",
            "description": "List asset libraries registered in Poly Vault with asset/file counts, contained asset kinds, top categories, and top tags.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "poly_vault_search_assets",
            "description": "Search indexed assets and crawled .unitypackage contents using multi-term ranked matching (names, tags, descriptions, render pipelines, and internal package file paths). Returns relevance-ranked summaries with matched file snippets.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Free-text multi-word query (searches names, tags, descriptions, and internal package files). Omit to list assets." },
                    "libraryId": { "type": "string" },
                    "kind": { "type": "string", "description": "Match asset format or contained asset kind: mesh, prefab, script, shader, texture, material, audio, scene, unitypackage, ..." },
                    "containsKind": { "type": "string", "description": "Filter specifically by a crawled asset kind inside a package (prefab, mesh, script, shader, ...)." },
                    "renderPipeline": { "type": "string", "description": "Filter by detected Unity render pipeline: URP, HDRP, or Built-in." },
                    "tag": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50 }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "poly_vault_get_asset",
            "description": "Get detailed info for one asset by assetId or name: description, tags, contained kinds, render pipelines, crawled package manifest (Unity package.json, README excerpt, top folders, sample files), preview path, and disk importables.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "assetId": { "type": "string" },
                    "name": { "type": "string" },
                    "libraryId": { "type": "string" }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "poly_vault_list_asset_files",
            "description": "Browse or search files inside a .unitypackage archive or an unpacked asset folder with filtering and pagination, so you can verify exact prefabs, scripts, shaders, or models before exporting.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "assetId": { "type": "string" },
                    "name": { "type": "string" },
                    "libraryId": { "type": "string" },
                    "query": { "type": "string", "description": "Filter internal paths by substring/keywords." },
                    "kind": { "type": "string", "description": "Filter by kind: prefab, mesh, script, shader, texture, material, audio, scene, ..." },
                    "extension": { "type": "string", "description": "Filter by file extension, e.g. '.prefab' or 'cs'." },
                    "folderPrefix": { "type": "string", "description": "Filter paths starting with this prefix (e.g. 'Assets/Polygon/Prefabs')." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200 },
                    "offset": { "type": "integer", "minimum": 0 }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "poly_vault_export_asset",
            "description": "Copy an asset into a project folder on disk. Importable files are copied; assets without importables copy their folder contents. Refuses destinations inside a Poly Vault library or a system folder.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "assetId": { "type": "string" },
                    "name": { "type": "string" },
                    "libraryId": { "type": "string" },
                    "destination": { "type": "string", "description": "Absolute path of the project folder to copy into." },
                    "subfolder": { "type": "string", "description": "Relative subfolder under destination (e.g. \"Assets/ThirdParty\")." },
                    "flatten": { "type": "boolean", "description": "Copy files directly into destination instead of destination/<asset name>." },
                    "overwrite": { "type": "boolean", "description": "Replace files that already exist." }
                },
                "required": ["destination"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "poly_vault_list_exports",
            "description": "List recent agent exports recorded by Poly Vault.",
            "inputSchema": {
                "type": "object",
                "properties": { "limit": { "type": "integer", "minimum": 1, "maximum": 50 } },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "poly_vault_overview",
            "description": "Return a compact Knowledge Graph overview (libraries, top categories, top tags, kinds, node/edge stats).",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "poly_vault_browse_dir",
            "description": "Browse a virtual library directory from the cached knowledge graph (subfolders and assets) without requiring OS filesystem permissions.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "libraryId": { "type": "string", "description": "Omit to list all registered libraries." },
                    "rel": { "type": "string", "description": "Relative subfolder path inside the library (e.g. \"3d/Props\")." }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "poly_vault_traverse",
            "description": "Traverse the asset knowledge graph (BFS neighborhood) starting from any node ID (lib:..., dir:..., asset:..., tag:..., kind:..., cat:..., pipeline:...).",
            "inputSchema": {
                "type": "object",
                "required": ["nodeId"],
                "properties": {
                    "nodeId": { "type": "string" },
                    "depth": { "type": "integer", "minimum": 1, "maximum": 4 },
                    "edgeTypes": { "type": "array", "items": { "type": "string" } },
                    "direction": { "type": "string", "enum": ["both", "out", "in"] },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 200 }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "poly_vault_related_assets",
            "description": "Find assets related to a given asset in the knowledge graph via shared tags, contained kinds, render pipelines, category, and naming tokens.",
            "inputSchema": {
                "type": "object",
                "required": ["assetId"],
                "properties": {
                    "assetId": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50 }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "poly_vault_find_path",
            "description": "Find the shortest knowledge-graph path between two nodes (e.g. two assets or a tag and a category).",
            "inputSchema": {
                "type": "object",
                "required": ["fromId", "toId"],
                "properties": {
                    "fromId": { "type": "string" },
                    "toId": { "type": "string" },
                    "maxDepth": { "type": "integer", "minimum": 1, "maximum": 10 }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "poly_vault_read_asset_file",
            "description": "Read a safe text/code/config file (.cs, .shader, .shadergraph, .json, .md, .txt, .mat, etc.) inside an unpacked asset folder OR inside a crawled .unitypackage archive without OS folder permissions.",
            "inputSchema": {
                "type": "object",
                "required": ["assetId", "relFile"],
                "properties": {
                    "assetId": { "type": "string" },
                    "relFile": { "type": "string" },
                    "maxBytes": { "type": "integer", "minimum": 1024, "maximum": 262144 }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "poly_vault_rebuild_graph",
            "description": "Crawl any uncached packages, perform a fresh scan of all registered Poly Vault libraries, and rebuild the cached knowledge graph.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
    ]
}

fn touch(
    sessions: &Mutex<HashMap<String, AgentSession>>,
    session_id: Option<&str>,
    client: Option<&Value>,
    tool: Option<&str>,
) -> String {
    let mut all = sessions
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let mut id = session_id.map(str::to_string);
    if id.as_deref().map(|s| all.contains_key(s)).unwrap_or(false) == false {
        if id.is_none() && client.is_none() && !all.is_empty() {
            let recent = all
                .values()
                .max_by_key(|s| s.last_seen_at)
                .map(|s| s.id.clone());
            id = recent;
        }
    }
    let id = id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let at = now_ms();

    let entry = all.entry(id.clone()).or_insert_with(|| AgentSession {
        id: id.clone(),
        name: client
            .and_then(|c| c.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("Unknown agent")
            .to_string(),
        version: client
            .and_then(|c| c.get("version"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        connected_at: at,
        last_seen_at: at,
        calls: 0,
        last_tool: String::new(),
        tools: HashMap::new(),
    });

    entry.last_seen_at = at;
    if let Some(name) = client.and_then(|c| c.get("name")).and_then(Value::as_str) {
        entry.name = name.to_string();
    }
    if let Some(version) = client
        .and_then(|c| c.get("version"))
        .and_then(Value::as_str)
    {
        entry.version = version.to_string();
    }
    if let Some(tool) = tool.filter(|t| !t.is_empty()) {
        entry.calls += 1;
        entry.last_tool = tool.to_string();
        *entry.tools.entry(tool.to_string()).or_insert(0) += 1;
    }
    id
}

fn export_asset(
    state: &AppState,
    args: &Value,
    session: Option<&AgentSession>,
) -> Result<Value, AgentError> {
    let libraries = state.scan_libraries();
    let (asset, library) = resolve_asset(&libraries, args)?;
    let destination = assert_destination(args.get("destination"), &state.library_paths())?;
    let subfolder = sanitize_subfolder(args.get("subfolder"))?;
    let root = destination.join(&subfolder);
    let flatten = args.get("flatten").and_then(Value::as_bool).unwrap_or(false);
    let overwrite = args.get("overwrite").and_then(Value::as_bool).unwrap_or(false);

    if !asset.folder.is_empty() && within_text(&root, Path::new(&asset.folder)) {
        return Err(AgentError::new(
            "destination cannot be the asset folder itself or inside it",
        ));
    }
    fs::create_dir_all(&root).map_err(|e| AgentError::new(format!("cannot create destination: {e}")))?;

    let sources = collect_sources(asset);
    let mut files: Vec<String> = Vec::new();
    let mut skipped_files: Vec<String> = Vec::new();
    let mut copied = 0usize;
    let mut skipped = 0usize;
    let mut bytes: u64 = 0;
    let mut seen_targets = std::collections::HashSet::new();

    for (source, rel) in sources {
        if copied + skipped >= MAX_EXPORT_FILES {
            break;
        }
        if !source.is_file() {
            skipped += 1;
            continue;
        }
        let rel_part = if flatten {
            source
                .file_name()
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("file"))
        } else {
            Path::new(&asset.name).join(if rel.is_empty() {
                source
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default()
            } else {
                rel.clone()
            })
        };
        let target = root.join(rel_part);
        if !within_text(&target, &root) {
            skipped += 1;
            continue;
        }
        let target_key = norm(&target);
        if !seen_targets.insert(target_key) {
            skipped += 1;
            continue;
        }
        if target.exists() && !overwrite {
            skipped += 1;
            skipped_files.push(paths::key(&target));
            continue;
        }
        if let Some(parent) = target.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::copy(&source, &target).is_err() {
            skipped += 1;
            continue;
        }
        let size = fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
        bytes += size;
        if bytes > MAX_COPY_BYTES {
            return Err(AgentError::new("export exceeds the 2 GB safety limit"));
        }
        files.push(paths::key(&target));
        copied += 1;
    }

    let record = json!({
        "id": uuid::Uuid::new_v4().to_string(),
        "assetId": asset.id,
        "assetName": asset.name,
        "libraryId": library.id,
        "libraryName": library.name,
        "destination": paths::key(&root),
        "fileCount": files.len(),
        "copied": copied,
        "skipped": skipped,
        "bytes": bytes,
        "flatten": flatten,
        "status": if copied > 0 { "done" } else { "skipped" },
        "files": files.iter().take(MAX_RECORDED_FILES).cloned().collect::<Vec<String>>(),
        "skippedFiles": skipped_files.iter().take(MAX_RECORDED_FILES).cloned().collect::<Vec<String>>(),
        "createdAt": now_iso(),
        "agent": session.map(|s| json!({ "name": s.name, "version": s.version })),
    });
    state.add_export(record.clone());

    let mut out = record;
    out["asset"] = asset_summary(asset, library);
    out["hint"] = json!(if copied > 0 {
        format!("Copied {copied} file(s) into {}", paths::key(&root))
    } else {
        "Nothing copied - every target file already exists (pass overwrite: true to replace)."
            .to_string()
    });
    Ok(out)
}

fn call_tool(state: &AppState, name: &str, args: &Value, session: &AgentSession) -> Result<Value, AgentError> {
    match name {
        "poly_vault_list_libraries" => {
            let libraries: Vec<Value> = state
                .crawl_missing_packages()
                .iter()
                .map(|lib| {
                    let mut cat_counts: HashMap<String, u32> = HashMap::new();
                    let mut tag_counts: HashMap<String, u32> = HashMap::new();
                    let mut contained_counts: BTreeMap<String, u32> = BTreeMap::new();
                    for asset in &lib.assets {
                        if !asset.category.is_empty() {
                            *cat_counts.entry(asset.category.clone()).or_insert(0) += 1;
                        }
                        for tag in &asset.tags {
                            *tag_counts.entry(tag.clone()).or_insert(0) += 1;
                        }
                        for (k, c) in &asset.contained_kind_counts {
                            *contained_counts.entry(k.clone()).or_insert(0) += c;
                        }
                    }
                    let mut top_cats: Vec<(String, u32)> = cat_counts.into_iter().collect();
                    top_cats.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
                    top_cats.truncate(15);

                    let mut top_tags: Vec<(String, u32)> = tag_counts.into_iter().collect();
                    top_tags.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
                    top_tags.truncate(25);

                    json!({
                        "libraryId": lib.id,
                        "name": lib.name,
                        "path": lib.path,
                        "assetCount": lib.assets.len(),
                        "fileCount": lib.file_count,
                        "containedKindCounts": contained_counts,
                        "topCategories": top_cats.into_iter().map(|(c, n)| json!({ "category": c, "count": n })).collect::<Vec<_>>(),
                        "topTags": top_tags.into_iter().map(|(t, n)| json!({ "tag": t, "count": n })).collect::<Vec<_>>(),
                    })
                })
                .collect();
            Ok(json!({ "libraries": libraries }))
        }

        "poly_vault_search_assets" => {
            let limit = clamp_limit(args);
            let kind = arg_str(args, "kind").map(str::to_lowercase);
            let contains_kind = arg_str(args, "containsKind").map(str::to_lowercase);
            let render_pipeline = arg_str(args, "renderPipeline").map(str::to_lowercase);
            let tag = arg_str(args, "tag").map(str::to_lowercase);
            let library_id = arg_str(args, "libraryId");
            let query = arg_str(args, "query");

            let mut scored_hits: Vec<(i32, String, Value)> = Vec::new();
            for lib in state.crawl_missing_packages() {
                if let Some(id) = library_id.filter(|s| !s.is_empty()) {
                    if lib.id != id {
                        continue;
                    }
                }
                for asset in &lib.assets {
                    if let Some(kind) = &kind {
                        let matches_disk = &asset.kind == kind || asset.kinds.iter().any(|k| k == kind);
                        let matches_contained = asset.contained_kinds.iter().any(|k| k == kind);
                        if !matches_disk && !matches_contained {
                            continue;
                        }
                    }
                    if let Some(ck) = &contains_kind {
                        if !asset.contained_kinds.iter().any(|k| k == ck) {
                            continue;
                        }
                    }
                    if let Some(rp) = &render_pipeline {
                        if !asset
                            .render_pipelines
                            .iter()
                            .any(|p| p.to_ascii_lowercase() == *rp)
                        {
                            continue;
                        }
                    }
                    if let Some(tag) = &tag {
                        if !asset.tags.iter().any(|t| &t.to_lowercase() == tag) {
                            continue;
                        }
                    }
                    let internal_paths = state.internal_paths_for_asset(&lib.path, asset);
                    let Some(m) = score_asset_query(asset, &internal_paths, query) else {
                        continue;
                    };
                    let mut summary = asset_summary(asset, &lib);
                    if query.is_some() {
                        summary["score"] = json!(m.score);
                        if !m.matched_terms.is_empty() {
                            summary["matchedTerms"] = json!(m.matched_terms);
                        }
                        if !m.matched_files.is_empty() {
                            summary["matchedFiles"] = json!(m.matched_files);
                        }
                    }
                    scored_hits.push((m.score, asset.name.to_lowercase(), summary));
                }
            }
            scored_hits.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
            let total = scored_hits.len();
            let returned: Vec<Value> = scored_hits
                .into_iter()
                .take(limit)
                .map(|(_, _, v)| v)
                .collect();
            Ok(json!({
                "total": total,
                "returned": returned,
                "query": query.unwrap_or(""),
            }))
        }

        "poly_vault_get_asset" => {
            let libraries = state.crawl_missing_packages();
            let (asset, library) = resolve_asset(&libraries, args)?;
            let mut out = asset_summary(asset, library);
            out["category"] = json!(asset.category);
            out["created"] = json!(asset.created);
            out["updated"] = json!(asset.updated);
            out["preview"] = asset
                .preview
                .as_ref()
                .map(|p| json!({ "path": p.path, "rel": p.rel }))
                .unwrap_or(Value::Null);
            if let Some(summary) = &asset.package_summary {
                out["packageSummary"] = json!(summary);
            }
            let total_importables = asset.importables.len();
            out["totalImportables"] = json!(total_importables);
            out["importablesTruncated"] = json!(total_importables > MAX_RECORDED_FILES);
            out["importables"] = json!(asset
                .importables
                .iter()
                .take(MAX_RECORDED_FILES)
                .map(|item| json!({
                    "name": item.name,
                    "rel": item.rel,
                    "kind": item.kind,
                    "path": item.path,
                }))
                .collect::<Vec<Value>>());
            Ok(out)
        }

        "poly_vault_list_asset_files" => {
            let libraries = state.crawl_missing_packages();
            let (asset, library) = resolve_asset(&libraries, args)?;

            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| (n as usize).clamp(1, 200))
                .unwrap_or(50);
            let offset = args.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
            let query_tokens = arg_str(args, "query")
                .map(split_search_tokens)
                .unwrap_or_default();
            let kind_filter = arg_str(args, "kind").map(str::to_ascii_lowercase);
            let ext_filter = arg_str(args, "extension")
                .map(|e| e.trim_start_matches('.').to_ascii_lowercase())
                .filter(|e| !e.is_empty());
            let prefix_filter = arg_str(args, "folderPrefix")
                .map(|p| p.replace('\\', "/").trim_matches('/').to_ascii_lowercase())
                .filter(|p| !p.is_empty());

            let internal = state.internal_paths_for_asset(&library.path, asset);
            let (source, all_entries): (&str, Vec<(String, String, String, String)>) =
                if !internal.is_empty() {
                    let entries = internal
                        .into_iter()
                        .map(|p| {
                            let name = p.rsplit('/').next().unwrap_or(&p).to_string();
                            let ext = Path::new(&name)
                                .extension()
                                .map(|e| e.to_string_lossy().to_ascii_lowercase())
                                .unwrap_or_default();
                            let kind = is_unity_kind_ext(&ext).to_string();
                            (p, name, kind, ext)
                        })
                        .collect();
                    ("unitypackage", entries)
                } else {
                    let entries = asset
                        .importables
                        .iter()
                        .map(|item| {
                            let ext = item.kind.to_ascii_lowercase();
                            let kind = is_unity_kind_ext(&ext).to_string();
                            (item.rel.clone(), item.name.clone(), kind, ext)
                        })
                        .collect();
                    ("filesystem", entries)
                };

            let filtered: Vec<Value> = all_entries
                .into_iter()
                .filter(|(p, _name, kind, ext)| {
                    if let Some(kf) = &kind_filter {
                        if kind != kf {
                            return false;
                        }
                    }
                    if let Some(ef) = &ext_filter {
                        if ext != ef {
                            return false;
                        }
                    }
                    let lower = p.to_ascii_lowercase();
                    if let Some(pf) = &prefix_filter {
                        if !lower.starts_with(pf) {
                            return false;
                        }
                    }
                    if !query_tokens.is_empty() {
                        for t in &query_tokens {
                            let variants = token_variants(t);
                            if !text_matches_variants(&lower, &variants) {
                                return false;
                            }
                        }
                    }
                    true
                })
                .map(|(p, name, kind, ext)| {
                    let dot_ext = if ext.is_empty() {
                        String::new()
                    } else {
                        format!(".{ext}")
                    };
                    let readable = SAFE_TEXT_EXTENSIONS.contains(&dot_ext.as_str())
                        || name.eq_ignore_ascii_case("readme")
                        || dot_ext == ".shadergraph";
                    json!({
                        "path": p,
                        "rel": p,
                        "name": name,
                        "kind": kind,
                        "ext": ext,
                        "readable": readable,
                    })
                })
                .collect();

            let total = filtered.len();
            let page: Vec<Value> = filtered.into_iter().skip(offset).take(limit).collect();

            Ok(json!({
                "assetId": asset.id,
                "assetName": asset.name,
                "source": source,
                "total": total,
                "offset": offset,
                "limit": limit,
                "files": page,
            }))
        }

        "poly_vault_export_asset" => export_asset(state, args, Some(session)),

        "poly_vault_list_exports" => {
            let limit = clamp_limit(args);
            let mut exports = state.exports_list();
            exports.reverse();
            Ok(json!({
                "exports": exports.into_iter().take(limit).collect::<Vec<Value>>(),
            }))
        }

        "poly_vault_overview" => {
            state.crawl_missing_packages();
            let idx = state.knowledge_index();
            Ok(json!({ "ok": true, "overview": idx.overview() }))
        }

        "poly_vault_browse_dir" => {
            let library_id = arg_str(args, "libraryId").filter(|s| !s.is_empty());
            let rel = arg_str(args, "rel").unwrap_or("");
            let idx = state.knowledge_index();
            idx.list_directory(library_id, rel)
                .ok_or_else(|| AgentError::coded("directory not found", "not_found"))
        }

        "poly_vault_traverse" => {
            let node_id = arg_str(args, "nodeId")
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AgentError::new("nodeId is required"))?;
            let depth = args.get("depth").and_then(Value::as_u64).map(|v| v as usize);
            let limit = args.get("limit").and_then(Value::as_u64).map(|v| v as usize);
            let direction = arg_str(args, "direction").unwrap_or("both");
            let edge_types: Vec<String> = args
                .get("edgeTypes")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let edge_slice = if edge_types.is_empty() {
                None
            } else {
                Some(edge_types.as_slice())
            };
            let idx = state.knowledge_index();
            idx.traverse(node_id, depth, edge_slice, direction, limit)
                .ok_or_else(|| AgentError::coded("node not found", "not_found"))
        }

        "poly_vault_related_assets" => {
            let asset_id = arg_str(args, "assetId")
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AgentError::new("assetId is required"))?;
            let limit = args.get("limit").and_then(Value::as_u64).map(|v| v as usize);
            let idx = state.knowledge_index();
            idx.related(asset_id, limit)
                .ok_or_else(|| AgentError::coded("asset not found", "not_found"))
        }

        "poly_vault_find_path" => {
            let from_id = arg_str(args, "fromId")
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AgentError::new("fromId is required"))?;
            let to_id = arg_str(args, "toId")
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AgentError::new("toId is required"))?;
            let max_depth = args.get("maxDepth").and_then(Value::as_u64).map(|v| v as usize);
            let idx = state.knowledge_index();
            Ok(idx.shortest_path(from_id, to_id, max_depth))
        }

        "poly_vault_read_asset_file" => {
            let asset_id = arg_str(args, "assetId")
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AgentError::new("assetId is required"))?;
            let rel_file = arg_str(args, "relFile")
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AgentError::new("relFile is required"))?;
            let max_bytes = args.get("maxBytes").and_then(Value::as_u64).map(|v| v as usize);
            state.crawl_missing_packages();
            let idx = state.knowledge_index();
            let (code, body) =
                read_asset_file_safe(idx.resolve_node(asset_id), rel_file, &state.library_paths(), max_bytes);
            if code != 200 {
                return Err(AgentError::new(
                    body.get("error").and_then(Value::as_str).unwrap_or("failed to read file"),
                ));
            }
            Ok(body)
        }

        "poly_vault_rebuild_graph" => {
            let idx = state.rebuild_knowledge();
            Ok(json!({ "ok": true, "overview": idx.overview() }))
        }

        _ => Err(AgentError::coded(
            format!("unknown tool: {name}"),
            "method_not_found",
        )),
    }
}

pub fn snapshot(state: &AppState) -> Value {
    let at = now_ms();
    let mut agents: Vec<Value> = {
        let sessions = state
            .agents
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        sessions
            .values()
            .map(|session| {
                json!({
                    "id": session.id,
                    "name": session.name,
                    "version": session.version,
                    "connectedAt": session.connected_at,
                    "lastSeenAt": session.last_seen_at,
                    "calls": session.calls,
                    "lastTool": session.last_tool,
                    "tools": session.tools,
                    "connected": at - session.last_seen_at < AGENT_TTL_MS,
                })
            })
            .collect()
    };
    agents.sort_by(|a, b| b["lastSeenAt"].as_i64().cmp(&a["lastSeenAt"].as_i64()));
    agents.truncate(20);

    let mut exports = state.exports_list();
    exports.reverse();
    exports.truncate(25);

    json!({
        "agents": agents,
        "exports": exports,
        "mcp": {
            "url": format!("http://{}:{}/mcp", state.bridge_host, state.bridge_port),
            "protocolVersion": PROTOCOL_VERSION,
            "tools": tools_json().len(),
        },
    })
}

fn handle_message(
    state: &AppState,
    message: &Value,
    session_header: Option<&str>,
) -> (Option<Value>, Option<String>) {
    let Some(object) = message.as_object() else {
        return (
            Some(rpc_error(&Value::Null, -32600, "invalid request")),
            session_header.map(str::to_string),
        );
    };
    let has_id = object.contains_key("id");
    let id = object.get("id").cloned().unwrap_or(Value::Null);

    if object.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
        || object.get("method").and_then(Value::as_str).is_none()
    {
        return (
            Some(rpc_error(&id, -32600, "invalid request")),
            session_header.map(str::to_string),
        );
    }
    let method = object.get("method").and_then(Value::as_str).unwrap_or("");
    let params = object.get("params").cloned().unwrap_or(json!({}));

    if method == "initialize" {
        let session_id = touch(
            &state.agents,
            session_header,
            params.get("clientInfo"),
            Some("initialize"),
        );
        let payload = rpc_result(
            &id,
            json!({
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {
                    "tools": { "listChanged": false },
                    "resources": { "subscribe": false, "listChanged": false }
                },
                "serverInfo": { "name": "poly-vault", "version": state.version },
                "instructions": "Poly Vault indexes local 3D/2D asset libraries, crawls .unitypackage manifests, and exposes a Knowledge Graph. Use poly_vault_overview / poly_vault_list_libraries to see categories/tags, poly_vault_search_assets to find packages (including internal files), poly_vault_browse_dir / poly_vault_traverse / poly_vault_related_assets to explore graph relationships, poly_vault_list_asset_files / poly_vault_read_asset_file to inspect files without OS folder permissions, then poly_vault_export_asset to copy into your project.",
            }),
        );
        return (Some(payload), Some(session_id));
    }

    if method == "ping" {
        return (
            has_id.then(|| rpc_result(&id, json!({}))),
            session_header.map(str::to_string),
        );
    }

    if method.starts_with("notifications/") || !has_id {
        if method.starts_with("notifications/") {
            let session_id = touch(&state.agents, session_header, None, None);
            return (None, Some(session_id));
        }
        return (None, session_header.map(str::to_string));
    }

    if method == "tools/list" {
        let session_id = touch(&state.agents, session_header, None, None);
        return (
            Some(rpc_result(&id, json!({ "tools": tools_json() }))),
            Some(session_id),
        );
    }

    if method == "tools/call" {
        let name = params.get("name").and_then(Value::as_str).unwrap_or("");
        let session_id = touch(&state.agents, session_header, None, Some(name));
        let session = {
            let sessions = state
                .agents
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            sessions.get(&session_id).cloned()
        };
        let args = params.get("arguments").cloned().unwrap_or(json!({}));
        let result = match session {
            Some(session) => call_tool(state, name, &args, &session),
            None => Err(AgentError::new("agent session lost")),
        };
        let payload = match result {
            Ok(value) => rpc_result(&id, tool_result(value)),
            Err(err) => rpc_result(
                &id,
                json!({
                    "content": [{ "type": "text", "text": err.message }],
                    "isError": true,
                }),
            ),
        };
        return (Some(payload), Some(session_id));
    }

    if method == "resources/list" {
        return (
            Some(rpc_result(
                &id,
                json!({
                    "resources": [
                        {
                            "uri": "polyvault://knowledge-graph/overview",
                            "name": "Poly Vault Knowledge Graph Overview",
                            "description": "Compact JSON summary of registered libraries, asset counts, tags, and kinds.",
                            "mimeType": "application/json"
                        },
                        {
                            "uri": "polyvault://knowledge-graph/guide",
                            "name": "Poly Vault AI Traversal Guide",
                            "description": "Quick reference for graph node IDs, package crawling, and traversal tools.",
                            "mimeType": "text/markdown"
                        }
                    ]
                }),
            )),
            session_header.map(str::to_string),
        );
    }

    if method == "resources/read" {
        let uri = params.get("uri").and_then(Value::as_str).unwrap_or("");
        if uri == "polyvault://knowledge-graph/overview" {
            let ov = state.knowledge_index().overview();
            let text = serde_json::to_string_pretty(&ov).unwrap_or_else(|_| "{}".into());
            return (
                Some(rpc_result(
                    &id,
                    json!({ "contents": [{ "uri": uri, "mimeType": "application/json", "text": text }] }),
                )),
                session_header.map(str::to_string),
            );
        }
        if uri == "polyvault://knowledge-graph/guide" {
            let guide = "# Poly Vault Knowledge Graph Guide\n\n- `lib:<libId>` library root\n- `dir:<libId>:<rel>` container directory\n- `asset:<assetId>` asset folder\n- `tag:<tag>`, `kind:<kind>`, `pipeline:<URP|HDRP|Built-in>`, `cat:<category>`\n\nUse `poly_vault_overview` -> `poly_vault_search_assets` / `poly_vault_browse_dir` -> `poly_vault_traverse` / `poly_vault_related_assets` -> `poly_vault_list_asset_files` / `poly_vault_read_asset_file` -> `poly_vault_export_asset`.";
            return (
                Some(rpc_result(
                    &id,
                    json!({ "contents": [{ "uri": uri, "mimeType": "text/markdown", "text": guide }] }),
                )),
                session_header.map(str::to_string),
            );
        }
        return (
            Some(rpc_error(&id, -32602, format!("resource not found: {uri}"))),
            session_header.map(str::to_string),
        );
    }

    if method == "prompts/list" {
        return (
            Some(rpc_result(&id, json!({ "prompts": [] }))),
            session_header.map(str::to_string),
        );
    }

    (
        Some(rpc_error(&id, -32601, format!("method not found: {method}"))),
        session_header.map(str::to_string),
    )
}

pub fn handle_rpc(
    state: &AppState,
    body: &Value,
    session_header: Option<&str>,
) -> (Option<Value>, Option<String>) {
    if let Some(messages) = body.as_array() {
        let mut replies = Vec::new();
        let mut session: Option<String> = session_header.map(str::to_string);
        for message in messages {
            let (payload, next) = handle_message(state, message, session.as_deref());
            if next.is_some() {
                session = next;
            }
            if let Some(payload) = payload {
                replies.push(payload);
            }
        }
        let payload = if replies.is_empty() {
            None
        } else {
            Some(Value::Array(replies))
        };
        return (payload, session);
    }
    handle_message(state, body, session_header)
}

pub fn close_session(state: &AppState, session_id: Option<&str>) {
    let Some(id) = session_id else { return };
    state
        .agents
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(id);
}

pub fn serve_stdio(state: &AppState) {
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut stdout = stdout.lock();
    let mut session: Option<String> = None;

    for line in stdin.lock().lines() {
        let Ok(raw) = line else { break };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(parsed) = serde_json::from_str::<Value>(trimmed) else {
            let err = rpc_error(&Value::Null, -32700, "parse error");
            let _ = writeln!(stdout, "{err}");
            let _ = stdout.flush();
            continue;
        };
        let (reply, next_session) = handle_rpc(state, &parsed, session.as_deref());
        if next_session.is_some() {
            session = next_session;
        }
        if let Some(payload) = reply {
            let _ = writeln!(stdout, "{payload}");
            let _ = stdout.flush();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (tempfile::TempDir, std::sync::Arc<AppState>) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("Lib");
        let chair = root.join("3d/Chair");
        fs::create_dir_all(&chair).unwrap();
        fs::write(chair.join("chair.fbx"), b"fake-fbx").unwrap();
        fs::write(chair.join("preview.png"), b"fake-png").unwrap();

        let state = std::sync::Arc::new(AppState::new(dir.path().join("data")));
        state.add_library(&root.to_string_lossy());
        (dir, state)
    }

    fn export_dir(dir: &tempfile::TempDir) -> PathBuf {
        dir.path().join("project")
    }

    #[test]
    fn refuses_libraries_system_folders_and_relative_paths() {
        let (dir, state) = fixture();
        let between = dir.path().join("project");
        let libs = state.library_paths();
        let ok = assert_destination(Some(&json!(between.to_string_lossy())), &libs);
        assert!(ok.is_ok());

        let inside_lib = assert_destination(
            Some(&json!(dir.path().join("Lib/3d").to_string_lossy())),
            &libs,
        );
        assert!(inside_lib.is_err());

        assert!(assert_destination(Some(&json!("relative/path")), &libs).is_err());
        assert!(assert_destination(None, &libs).is_err());
    }

    #[test]
    fn subfolder_cannot_escape_destination() {
        assert_eq!(
            sanitize_subfolder(Some(&json!("Assets/ThirdParty"))).unwrap(),
            PathBuf::from("Assets").join("ThirdParty")
        );
        assert!(sanitize_subfolder(Some(&json!("../escape"))).is_err());
        assert!(sanitize_subfolder(Some(&json!("/abs"))).is_err());
        assert_eq!(sanitize_subfolder(None).unwrap(), PathBuf::new());
    }

    #[tokio::test]
    async fn exports_assets_and_reports_sessions() {
        let (dir, state) = fixture();
        let (init, session) = handle_rpc(
            &state,
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": PROTOCOL_VERSION,
                    "clientInfo": { "name": "rust-agent", "version": "1.0.0" },
                    "capabilities": {}
                }
            }),
            None,
        );
        assert_eq!(init.unwrap()["result"]["serverInfo"]["name"], "poly-vault");
        let session = session.unwrap();

        let (list, _) = handle_rpc(
            &state,
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
            Some(&session),
        );
        let tools = list.unwrap()["result"]["tools"].as_array().unwrap().len();
        assert_eq!(tools, 13);

        let target = export_dir(&dir);
        let (export, _) = handle_rpc(
            &state,
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "poly_vault_export_asset",
                    "arguments": { "name": "Chair", "destination": target.to_string_lossy() }
                }
            }),
            Some(&session),
        );
        let export = export.unwrap();
        assert!(export["result"]["isError"].is_null());
        assert_eq!(export["result"]["structuredContent"]["copied"], 1);
        assert!(target.join("Chair").join("chair.fbx").is_file());

        let snap = snapshot(&state);
        assert_eq!(snap["agents"].as_array().unwrap().len(), 1);
        assert_eq!(snap["agents"][0]["name"], "rust-agent");
        assert_eq!(snap["agents"][0]["connected"], true);
        assert_eq!(snap["exports"].as_array().unwrap().len(), 1);
        assert_eq!(snap["exports"][0]["assetName"], "Chair");
        assert!(snap["mcp"]["url"].as_str().unwrap().ends_with("/mcp"));

        let (blocked, _) = handle_rpc(
            &state,
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "poly_vault_export_asset",
                    "arguments": {
                        "name": "Chair",
                        "destination": dir.path().join("Lib").to_string_lossy()
                    }
                }
            }),
            Some(&session),
        );
        assert_eq!(blocked.unwrap()["result"]["isError"], true);
    }

    #[tokio::test]
    async fn crawls_unitypackages_searches_contents_and_caches_in_library() {
        use flate2::write::GzEncoder;
        use flate2::Compression;
        use std::io::Write;

        fn hdr(name: &str, size: usize) -> [u8; 512] {
            let mut h = [0u8; 512];
            let nb = name.as_bytes();
            h[..nb.len()].copy_from_slice(nb);
            h[100..108].copy_from_slice(b"0000644\0");
            h[108..116].copy_from_slice(b"0000000\0");
            h[116..124].copy_from_slice(b"0000000\0");
            h[124..136].copy_from_slice(format!("{size:011o}\0").as_bytes());
            h[136..148].copy_from_slice(b"00000000000\0");
            h[148..156].copy_from_slice(b"        ");
            h[156] = b'0';
            h[257..263].copy_from_slice(b"ustar\0");
            h[263..265].copy_from_slice(b"00");
            let sum: u32 = h.iter().map(|&b| b as u32).sum();
            h[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
            h
        }

        fn build_pkg(items: &[(&str, &str, &[u8])]) -> Vec<u8> {
            let mut enc = GzEncoder::new(Vec::new(), Compression::default());
            for (guid, p, data) in items {
                enc.write_all(&hdr(&format!("{guid}/asset"), data.len())).unwrap();
                enc.write_all(data).unwrap();
                let pad = (512 - (data.len() % 512)) % 512;
                if pad > 0 {
                    enc.write_all(&vec![0u8; pad]).unwrap();
                }
                enc.write_all(&hdr(&format!("{guid}/pathname"), p.len())).unwrap();
                enc.write_all(p.as_bytes()).unwrap();
                let pad = (512 - (p.len() % 512)) % 512;
                if pad > 0 {
                    enc.write_all(&vec![0u8; pad]).unwrap();
                }
            }
            enc.write_all(&[0u8; 1024]).unwrap();
            enc.finish().unwrap()
        }

        let dir = tempfile::tempdir().unwrap();
        let lib_root = dir.path().join("ExtLib");
        let pack_dir = lib_root.join("Environments/MysteryBundle");
        fs::create_dir_all(&pack_dir).unwrap();
        let pkg_bytes = build_pkg(&[
            ("1111aaaa2222bbbb3333cccc4444dddd", "Assets/Forest/Prefabs/PineTree_01.prefab", b"prefab"),
            ("2222aaaa2222bbbb3333cccc4444dddd", "Assets/Forest/Models/PineTree.fbx", b"fbx"),
            ("3333aaaa2222bbbb3333cccc4444dddd", "Assets/Forest/Shaders/WindFoliage.shadergraph", b"shader"),
            ("4444aaaa2222bbbb3333cccc4444dddd", "Assets/Forest/README.md", b"Stylized URP pine forest kit."),
        ]);
        fs::write(pack_dir.join("ForestPack.unitypackage"), pkg_bytes).unwrap();

        let state = std::sync::Arc::new(AppState::new(dir.path().join("data")));
        state.add_library(&lib_root.to_string_lossy());

        let (init, session) = handle_rpc(
            &state,
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "protocolVersion": PROTOCOL_VERSION, "clientInfo": { "name": "test", "version": "1" } }
            }),
            None,
        );
        assert!(init.is_some());
        let session = session.unwrap();

        // Multi-word query targeting internal .unitypackage content ("pine tree")
        let (search, _) = handle_rpc(
            &state,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "poly_vault_search_assets",
                    "arguments": { "query": "pine trees", "kind": "mesh", "renderPipeline": "URP" }
                }
            }),
            Some(&session),
        );
        let search_json = search.unwrap();
        let sc = &search_json["result"]["structuredContent"];
        assert_eq!(sc["total"], 1);
        assert_eq!(sc["returned"][0]["name"], "MysteryBundle");
        assert!(sc["returned"][0]["matchedFiles"].as_array().unwrap().len() >= 1);

        // Cache file is persisted inside the library directory
        assert!(lib_root.join(".polyvault/package-cache.json").is_file());

        // Inspect detailed manifest + list internal files
        let (get_res, _) = handle_rpc(
            &state,
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "poly_vault_get_asset",
                    "arguments": { "name": "MysteryBundle" }
                }
            }),
            Some(&session),
        );
        let get_sc = &get_res.unwrap()["result"]["structuredContent"];
        assert_eq!(get_sc["kind"], "unitypackage");
        assert!(get_sc["packageSummary"]["readmeExcerpt"]
            .as_str()
            .unwrap()
            .contains("Stylized URP"));

        let (files_res, _) = handle_rpc(
            &state,
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "poly_vault_list_asset_files",
                    "arguments": { "name": "MysteryBundle", "kind": "shader" }
                }
            }),
            Some(&session),
        );
        let files_sc = &files_res.unwrap()["result"]["structuredContent"];
        assert_eq!(files_sc["source"], "unitypackage");
        assert_eq!(files_sc["total"], 1);
        assert_eq!(
            files_sc["files"][0]["path"],
            "Assets/Forest/Shaders/WindFoliage.shadergraph"
        );
        assert_eq!(files_sc["files"][0]["readable"], true);

        // Read README.md directly from inside the .unitypackage without extracting it
        let asset_id = get_sc["assetId"].as_str().unwrap().to_string();
        let node_id = get_sc["nodeId"].as_str().unwrap().to_string();
        let (read_res, _) = handle_rpc(
            &state,
            &json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "poly_vault_read_asset_file",
                    "arguments": { "assetId": asset_id, "relFile": "Assets/Forest/README.md" }
                }
            }),
            Some(&session),
        );
        let read_sc = &read_res.unwrap()["result"]["structuredContent"];
        assert_eq!(read_sc["source"], "unitypackage");
        assert!(read_sc["content"].as_str().unwrap().contains("Stylized URP pine forest kit."));

        // Traverse knowledge graph from asset node -> pipeline:URP / kind:shader
        let (trav_res, _) = handle_rpc(
            &state,
            &json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {
                    "name": "poly_vault_traverse",
                    "arguments": { "nodeId": node_id, "depth": 1 }
                }
            }),
            Some(&session),
        );
        let trav_sc = &trav_res.unwrap()["result"]["structuredContent"];
        let trav_nodes = trav_sc["nodes"].as_array().unwrap();
        assert!(trav_nodes.iter().any(|n| n["id"] == "pipeline:URP"));
        assert!(trav_nodes.iter().any(|n| n["id"] == "kind:shader"));

        // Verify MCP resources/list and resources/read
        let (res_list, _) = handle_rpc(
            &state,
            &json!({ "jsonrpc": "2.0", "id": 7, "method": "resources/list" }),
            Some(&session),
        );
        assert_eq!(res_list.unwrap()["result"]["resources"].as_array().unwrap().len(), 2);

        let (res_read, _) = handle_rpc(
            &state,
            &json!({
                "jsonrpc": "2.0",
                "id": 8,
                "method": "resources/read",
                "params": { "uri": "polyvault://knowledge-graph/overview" }
            }),
            Some(&session),
        );
        let res_read_json = res_read.unwrap();
        let ov_text = res_read_json["result"]["contents"][0]["text"]
            .as_str()
            .unwrap();
        assert!(ov_text.contains("\"stats\""));
        assert!(ov_text.contains("\"assets\": 1"));
    }
}
