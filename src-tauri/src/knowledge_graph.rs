use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::library::{kind_of_ext, LibraryScan, TreeNode};
use crate::package_crawler::{is_unity_kind_ext, read_unitypackage_text_file};
use crate::paths::{key, resolve, within_library};
use crate::time::now_iso;

pub const GRAPH_VERSION: u32 = 1;
const MAX_RELATED_PER_ASSET: usize = 6;
const DEFAULT_SEARCH_LIMIT: usize = 25;
const MAX_SEARCH_LIMIT: usize = 100;
const DEFAULT_READ_BYTES: usize = 65_536;
const MAX_READ_BYTES: usize = 262_144;

pub const SAFE_TEXT_EXTENSIONS: &[&str] = &[
    ".txt", ".md", ".markdown", ".json", ".cs", ".shader", ".cginc", ".hlsl", ".glsl",
    ".compute", ".asmdef", ".asmref", ".mat", ".mtl", ".yaml", ".yml", ".xml", ".csv",
    ".ini", ".cfg", ".uss", ".uxml", ".js", ".ts", ".py", ".meta", ".anim", ".controller",
    ".prefab", ".scene", ".log", ".svg",
];

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GraphStats {
    pub libraries: usize,
    pub containers: usize,
    pub assets: usize,
    pub tags: usize,
    pub kinds: usize,
    pub categories: usize,
    pub node_count: usize,
    pub edge_count: usize,
    pub build_ms: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GraphData {
    pub version: u32,
    pub built_at: String,
    pub library_signature: String,
    pub stats: GraphStats,
    pub nodes: Vec<Value>,
    pub edges: Vec<Value>,
}

pub fn normalize_rel(rel: &str) -> String {
    rel.replace('\\', "/")
        .trim_matches('/')
        .to_string()
}

pub fn tokenize(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    let mut expanded = String::with_capacity(text.len() + 8);
    let mut prev_lower_or_digit = false;
    for ch in text.chars() {
        if ch.is_ascii_uppercase() && prev_lower_or_digit {
            expanded.push(' ');
        }
        expanded.push(ch);
        prev_lower_or_digit = ch.is_ascii_lowercase() || ch.is_ascii_digit();
    }

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let lower = expanded.to_lowercase();
    for part in lower.split(|c: char| !c.is_ascii_alphanumeric()) {
        if part.is_empty() {
            continue;
        }
        if part.len() < 2 && part != "2d" && part != "3d" {
            continue;
        }
        if seen.insert(part.to_string()) {
            out.push(part.to_string());
        }
    }

    let whole: String = text
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    if whole.len() >= 2 && seen.insert(whole.clone()) {
        out.push(whole);
    }
    out
}

pub fn library_signature(libs: &[LibraryScan]) -> String {
    libs.iter()
        .map(|l| format!("{}:{}", l.id, key(&l.path)))
        .collect::<Vec<_>>()
        .join("|")
}

#[allow(dead_code)]
pub fn build_graph_data(libraries: &[LibraryScan]) -> GraphData {
    build_graph_data_with_paths(libraries, &HashMap::new())
}

pub fn build_graph_data_with_paths(
    libraries: &[LibraryScan],
    internal_paths_by_asset: &HashMap<String, Vec<String>>,
) -> GraphData {
    let started = Instant::now();
    let mut nodes: Vec<Value> = Vec::new();
    let mut edges: Vec<Value> = Vec::new();
    let mut seen_nodes: HashSet<String> = HashSet::new();
    let mut tag_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut kind_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut category_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut pipeline_counts: BTreeMap<String, usize> = BTreeMap::new();

    #[derive(Clone)]
    struct AssetLite {
        id: String,
        name: String,
        category: String,
        tags: Vec<String>,
        contained_kinds: Vec<String>,
        render_pipelines: Vec<String>,
        extra_tokens: Vec<String>,
    }
    let mut asset_lites: Vec<AssetLite> = Vec::new();

    fn push_node(nodes: &mut Vec<Value>, seen: &mut HashSet<String>, id: &str, node: Value) {
        if seen.insert(id.to_string()) {
            nodes.push(node);
        }
    }

    for lib in libraries {
        let lib_node_id = format!("lib:{}", lib.id);
        push_node(
            &mut nodes,
            &mut seen_nodes,
            &lib_node_id,
            json!({
                "id": lib_node_id,
                "type": "library",
                "libId": lib.id,
                "name": lib.name,
                "path": lib.path,
                "assetCount": lib.asset_count,
                "fileCount": lib.file_count,
                "sizeBytes": lib.size_bytes,
                "kindCounts": lib.kind_counts,
                "tags": lib.tags,
                "description": lib.description,
                "created": lib.created,
                "updated": lib.updated,
            }),
        );

        fn walk_tree(
            lib: &LibraryScan,
            tree_nodes: &[TreeNode],
            parent_id: &str,
            nodes: &mut Vec<Value>,
            edges: &mut Vec<Value>,
            seen_nodes: &mut HashSet<String>,
            tag_counts: &mut BTreeMap<String, usize>,
            kind_counts: &mut BTreeMap<String, usize>,
            category_counts: &mut BTreeMap<String, usize>,
            pipeline_counts: &mut BTreeMap<String, usize>,
            internal_paths_by_asset: &HashMap<String, Vec<String>>,
            asset_lites: &mut Vec<AssetLite>,
        ) {
            for n in tree_nodes {
                if n.node_type == "container" {
                    let rel = normalize_rel(&n.rel);
                    let dir_id = format!("dir:{}:{}", lib.id, rel);
                    if seen_nodes.insert(dir_id.clone()) {
                        nodes.push(json!({
                            "id": dir_id,
                            "type": "container",
                            "libId": lib.id,
                            "libraryName": lib.name,
                            "rel": rel,
                            "name": n.name,
                            "path": n.path,
                            "parentId": parent_id,
                            "assetCount": n.asset_count,
                            "fileCount": n.file_count,
                            "sizeBytes": n.size_bytes,
                            "kindCounts": n.kind_counts,
                            "tags": n.tags,
                            "description": n.description,
                            "created": n.created,
                            "updated": n.updated,
                        }));
                    }
                    edges.push(json!({ "from": parent_id, "to": dir_id, "type": "CONTAINS", "weight": 1 }));
                    walk_tree(
                        lib,
                        &n.children,
                        &dir_id,
                        nodes,
                        edges,
                        seen_nodes,
                        tag_counts,
                        kind_counts,
                        category_counts,
                        pipeline_counts,
                        internal_paths_by_asset,
                        asset_lites,
                    );
                } else if n.node_type == "asset" {
                    if let Some(a) = &n.asset {
                        let asset_node_id = format!("asset:{}", a.id);
                        let rel_path = normalize_rel(&a.rel_path);
                        let category = normalize_rel(&a.category);
                        let importables_summary: Vec<Value> = a
                            .importables
                            .iter()
                            .map(|i| json!({ "name": i.name, "rel": i.rel, "kind": i.kind }))
                            .collect();

                        let internal_paths = internal_paths_by_asset
                            .get(&a.id)
                            .cloned()
                            .unwrap_or_default();

                        if seen_nodes.insert(asset_node_id.clone()) {
                            let mut node_obj = json!({
                                "id": asset_node_id,
                                "type": "asset",
                                "assetId": a.id,
                                "libId": a.library_id,
                                "libraryName": a.library_name,
                                "relPath": rel_path,
                                "category": category,
                                "parentId": parent_id,
                                "name": a.name,
                                "folder": a.folder,
                                "kind": a.kind,
                                "kinds": a.kinds,
                                "kindCounts": a.kind_counts,
                                "importable": a.importable,
                                "fileCount": a.file_count,
                                "sizeBytes": a.size_bytes,
                                "tags": a.tags,
                                "description": a.description,
                                "hasPreview": a.preview.is_some(),
                                "previewRel": a.preview.as_ref().map(|p| p.rel.clone()),
                                "importableCount": a.importables.len(),
                                "importables": importables_summary,
                                "created": a.created,
                                "updated": a.updated,
                            });
                            if !a.contained_kinds.is_empty() {
                                node_obj["containedKinds"] = json!(a.contained_kinds);
                            }
                            if !a.contained_kind_counts.is_empty() {
                                node_obj["containedKindCounts"] = json!(a.contained_kind_counts);
                            }
                            if !a.render_pipelines.is_empty() {
                                node_obj["renderPipelines"] = json!(a.render_pipelines);
                            }
                            if let Some(summary) = &a.package_summary {
                                node_obj["packageSummary"] = json!(summary);
                                node_obj["entryCount"] = json!(summary.entry_count);
                            }
                            if !internal_paths.is_empty() {
                                node_obj["internalPaths"] = json!(internal_paths);
                            }
                            nodes.push(node_obj);
                        }

                        edges.push(json!({
                            "from": parent_id,
                            "to": asset_node_id,
                            "type": "CONTAINS",
                            "weight": 1
                        }));

                        for tag in &a.tags {
                            *tag_counts.entry(tag.clone()).or_insert(0) += 1;
                            edges.push(json!({
                                "from": asset_node_id,
                                "to": format!("tag:{tag}"),
                                "type": "HAS_TAG",
                                "weight": 1
                            }));
                        }
                        let mut emitted_kinds: HashSet<String> = HashSet::new();
                        for kind in a.kinds.iter().chain(a.contained_kinds.iter()) {
                            if emitted_kinds.insert(kind.clone()) {
                                *kind_counts.entry(kind.clone()).or_insert(0) += 1;
                                edges.push(json!({
                                    "from": asset_node_id,
                                    "to": format!("kind:{kind}"),
                                    "type": "HAS_KIND",
                                    "weight": 1
                                }));
                            }
                        }
                        for pipeline in &a.render_pipelines {
                            *pipeline_counts.entry(pipeline.clone()).or_insert(0) += 1;
                            edges.push(json!({
                                "from": asset_node_id,
                                "to": format!("pipeline:{pipeline}"),
                                "type": "HAS_PIPELINE",
                                "weight": 1
                            }));
                        }
                        if !category.is_empty() {
                            *category_counts.entry(category.clone()).or_insert(0) += 1;
                            edges.push(json!({
                                "from": asset_node_id,
                                "to": format!("cat:{category}"),
                                "type": "IN_CATEGORY",
                                "weight": 1
                            }));
                        }

                        let mut extra_tokens = Vec::new();
                        if let Some(summary) = &a.package_summary {
                            for tf in &summary.top_folders {
                                extra_tokens.extend(tokenize(&tf.path));
                            }
                            if let Some(info) = &summary.unity_info {
                                extra_tokens.extend(tokenize(&info.display_name));
                                for kw in &info.keywords {
                                    extra_tokens.extend(tokenize(kw));
                                }
                            }
                        }
                        extra_tokens.sort();
                        extra_tokens.dedup();
                        extra_tokens.truncate(30);

                        asset_lites.push(AssetLite {
                            id: asset_node_id,
                            name: a.name.clone(),
                            category,
                            tags: a.tags.clone(),
                            contained_kinds: a.contained_kinds.clone(),
                            render_pipelines: a.render_pipelines.clone(),
                            extra_tokens,
                        });
                    }
                }
            }
        }

        walk_tree(
            lib,
            &lib.tree,
            &lib_node_id,
            &mut nodes,
            &mut edges,
            &mut seen_nodes,
            &mut tag_counts,
            &mut kind_counts,
            &mut category_counts,
            &mut pipeline_counts,
            internal_paths_by_asset,
            &mut asset_lites,
        );
    }

    for (tag, count) in &tag_counts {
        let id = format!("tag:{tag}");
        push_node(&mut nodes, &mut seen_nodes, &id, json!({ "id": id, "type": "tag", "name": tag, "assetCount": count }));
    }
    for (kind, count) in &kind_counts {
        let id = format!("kind:{kind}");
        push_node(&mut nodes, &mut seen_nodes, &id, json!({ "id": id, "type": "kind", "name": kind, "assetCount": count }));
    }
    for (cat, count) in &category_counts {
        let id = format!("cat:{cat}");
        push_node(&mut nodes, &mut seen_nodes, &id, json!({ "id": id, "type": "category", "name": cat, "assetCount": count }));
    }
    for (pipeline, count) in &pipeline_counts {
        let id = format!("pipeline:{pipeline}");
        push_node(&mut nodes, &mut seen_nodes, &id, json!({ "id": id, "type": "pipeline", "name": pipeline, "assetCount": count }));
    }

    // Build sparse RELATED_TO edges using inverted postings.
    let mut postings: HashMap<String, Vec<(usize, f64)>> = HashMap::new();
    for (idx, a) in asset_lites.iter().enumerate() {
        for tag in &a.tags {
            postings.entry(format!("t:{tag}")).or_default().push((idx, 3.0));
        }
        if !a.category.is_empty() {
            postings
                .entry(format!("c:{}", a.category))
                .or_default()
                .push((idx, 2.0));
        }
        for tok in tokenize(&a.name) {
            postings.entry(format!("n:{tok}")).or_default().push((idx, 1.5));
        }
        for ck in &a.contained_kinds {
            postings.entry(format!("k:{ck}")).or_default().push((idx, 1.1));
        }
        for rp in &a.render_pipelines {
            postings.entry(format!("p:{rp}")).or_default().push((idx, 1.4));
        }
        for tok in &a.extra_tokens {
            postings.entry(format!("x:{tok}")).or_default().push((idx, 1.2));
        }
    }

    let mut seen_pairs: HashSet<(String, String)> = HashSet::new();
    for (i, a) in asset_lites.iter().enumerate() {
        let mut scores: HashMap<usize, f64> = HashMap::new();
        let mut reasons: HashMap<usize, Vec<String>> = HashMap::new();

        let mut accumulate = |key: &str, label: String| {
            let Some(list) = postings.get(key) else { return };
            if list.len() < 2 || list.len() > 400 {
                return;
            }
            let idf = 1.0 / ((2.0 + list.len() as f64).log2());
            for &(j, w) in list {
                if j == i {
                    continue;
                }
                *scores.entry(j).or_insert(0.0) += w * idf;
                let r = reasons.entry(j).or_default();
                if !r.contains(&label) && r.len() < 5 {
                    r.push(label.clone());
                }
            }
        };

        for tag in &a.tags {
            accumulate(&format!("t:{tag}"), format!("tag:{tag}"));
        }
        if !a.category.is_empty() {
            accumulate(&format!("c:{}", a.category), format!("category:{}", a.category));
        }
        for tok in tokenize(&a.name) {
            accumulate(&format!("n:{tok}"), format!("name:{tok}"));
        }
        for ck in &a.contained_kinds {
            accumulate(&format!("k:{ck}"), format!("contains:{ck}"));
        }
        for rp in &a.render_pipelines {
            accumulate(&format!("p:{rp}"), format!("pipeline:{rp}"));
        }
        for tok in &a.extra_tokens {
            accumulate(&format!("x:{tok}"), format!("pkg:{tok}"));
        }

        let mut ranked: Vec<(usize, f64)> = scores.into_iter().collect();
        ranked.sort_by(|x, y| y.1.partial_cmp(&x.1).unwrap_or(std::cmp::Ordering::Equal));
        ranked.truncate(MAX_RELATED_PER_ASSET);

        for (j, score) in ranked {
            if score < 0.35 {
                continue;
            }
            let b = &asset_lites[j];
            let pair = if a.id < b.id {
                (a.id.clone(), b.id.clone())
            } else {
                (b.id.clone(), a.id.clone())
            };
            if seen_pairs.insert(pair) {
                let r = reasons.remove(&j).unwrap_or_default();
                edges.push(json!({
                    "from": a.id,
                    "to": b.id,
                    "type": "RELATED_TO",
                    "weight": (score * 1000.0).round() / 1000.0,
                    "reasons": r,
                }));
            }
        }
    }

    let container_count = nodes
        .iter()
        .filter(|n| n.get("type").and_then(Value::as_str) == Some("container"))
        .count();
    let build_ms = ((started.elapsed().as_secs_f64() * 1000.0) * 100.0).round() / 100.0;

    let stats = GraphStats {
        libraries: libraries.len(),
        containers: container_count,
        assets: asset_lites.len(),
        tags: tag_counts.len(),
        kinds: kind_counts.len(),
        categories: category_counts.len(),
        node_count: nodes.len(),
        edge_count: edges.len(),
        build_ms,
    };

    GraphData {
        version: GRAPH_VERSION,
        built_at: now_iso(),
        library_signature: library_signature(libraries),
        stats,
        nodes,
        edges,
    }
}

pub struct KnowledgeIndex {
    pub data: GraphData,
    by_id: HashMap<String, usize>,
    by_asset_id: HashMap<String, usize>,
    by_path: HashMap<String, usize>,
    out_edges: Vec<Vec<usize>>,
    in_edges: Vec<Vec<usize>>,
    token_index: HashMap<String, HashSet<usize>>,
    tag_index: HashMap<String, HashSet<usize>>,
    kind_index: HashMap<String, HashSet<usize>>,
    asset_indices: Vec<usize>,
    library_indices: Vec<usize>,
    tag_indices: Vec<usize>,
    kind_indices: Vec<usize>,
}

impl KnowledgeIndex {
    pub fn from_data(data: GraphData) -> Self {
        let n_nodes = data.nodes.len();
        let mut by_id = HashMap::with_capacity(n_nodes);
        let mut by_asset_id = HashMap::new();
        let mut by_path = HashMap::new();
        let mut token_index: HashMap<String, HashSet<usize>> = HashMap::new();
        let mut tag_index: HashMap<String, HashSet<usize>> = HashMap::new();
        let mut kind_index: HashMap<String, HashSet<usize>> = HashMap::new();
        let mut asset_indices = Vec::new();
        let mut library_indices = Vec::new();
        let mut tag_indices = Vec::new();
        let mut kind_indices = Vec::new();

        for (idx, node) in data.nodes.iter().enumerate() {
            let id = node.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let ntype = node.get("type").and_then(Value::as_str).unwrap_or("");
            if !id.is_empty() {
                by_id.insert(id, idx);
            }

            match ntype {
                "library" => {
                    library_indices.push(idx);
                    if let Some(p) = node.get("path").and_then(Value::as_str) {
                        by_path.insert(key(p), idx);
                    }
                }
                "container" => {
                    if let Some(p) = node.get("path").and_then(Value::as_str) {
                        by_path.insert(key(p), idx);
                    }
                }
                "asset" => {
                    asset_indices.push(idx);
                    if let Some(aid) = node.get("assetId").and_then(Value::as_str) {
                        by_asset_id.insert(aid.to_string(), idx);
                    }
                    if let Some(p) = node.get("folder").and_then(Value::as_str) {
                        by_path.insert(key(p), idx);
                    }
                    if let Some(tags) = node.get("tags").and_then(Value::as_array) {
                        for t in tags.iter().filter_map(Value::as_str) {
                            tag_index.entry(t.to_string()).or_default().insert(idx);
                        }
                    }
                    if let Some(kinds) = node.get("kinds").and_then(Value::as_array) {
                        for k in kinds.iter().filter_map(Value::as_str) {
                            kind_index.entry(k.to_string()).or_default().insert(idx);
                        }
                    }
                    if let Some(kinds) = node.get("containedKinds").and_then(Value::as_array) {
                        for k in kinds.iter().filter_map(Value::as_str) {
                            kind_index.entry(k.to_string()).or_default().insert(idx);
                        }
                    }
                }
                "tag" => tag_indices.push(idx),
                "kind" => kind_indices.push(idx),
                _ => {}
            }

            for field in ["name", "relPath", "rel", "category", "description"] {
                if let Some(s) = node.get(field).and_then(Value::as_str) {
                    for tok in tokenize(s) {
                        token_index.entry(tok).or_default().insert(idx);
                    }
                }
            }
            for arr_field in ["tags", "kinds", "containedKinds", "renderPipelines", "internalPaths"] {
                if let Some(arr) = node.get(arr_field).and_then(Value::as_array) {
                    for s in arr.iter().filter_map(Value::as_str) {
                        for tok in tokenize(s) {
                            token_index.entry(tok).or_default().insert(idx);
                        }
                    }
                }
            }
            if let Some(summary) = node.get("packageSummary") {
                if let Some(readme) = summary.get("readmeExcerpt").and_then(Value::as_str) {
                    for tok in tokenize(readme) {
                        token_index.entry(tok).or_default().insert(idx);
                    }
                }
                if let Some(info) = summary.get("unityInfo") {
                    for f in ["displayName", "description"] {
                        if let Some(s) = info.get(f).and_then(Value::as_str) {
                            for tok in tokenize(s) {
                                token_index.entry(tok).or_default().insert(idx);
                            }
                        }
                    }
                }
            }
            if let Some(imps) = node.get("importables").and_then(Value::as_array) {
                for imp in imps {
                    if let Some(name) = imp.get("name").and_then(Value::as_str) {
                        for tok in tokenize(name) {
                            token_index.entry(tok).or_default().insert(idx);
                        }
                    }
                }
            }
        }

        tag_indices.sort_by(|&a, &b| {
            let ca = data.nodes[a].get("assetCount").and_then(Value::as_u64).unwrap_or(0);
            let cb = data.nodes[b].get("assetCount").and_then(Value::as_u64).unwrap_or(0);
            cb.cmp(&ca).then_with(|| {
                let na = data.nodes[a].get("name").and_then(Value::as_str).unwrap_or("");
                let nb = data.nodes[b].get("name").and_then(Value::as_str).unwrap_or("");
                na.cmp(nb)
            })
        });

        kind_indices.sort_by(|&a, &b| {
            let ca = data.nodes[a].get("assetCount").and_then(Value::as_u64).unwrap_or(0);
            let cb = data.nodes[b].get("assetCount").and_then(Value::as_u64).unwrap_or(0);
            cb.cmp(&ca)
        });

        let mut out_edges = vec![Vec::new(); n_nodes];
        let mut in_edges = vec![Vec::new(); n_nodes];
        for (eidx, edge) in data.edges.iter().enumerate() {
            let from = edge.get("from").and_then(Value::as_str).unwrap_or("");
            let to = edge.get("to").and_then(Value::as_str).unwrap_or("");
            if let (Some(&u), Some(&v)) = (by_id.get(from), by_id.get(to)) {
                out_edges[u].push(eidx);
                in_edges[v].push(eidx);
            }
        }

        Self {
            data,
            by_id,
            by_asset_id,
            by_path,
            out_edges,
            in_edges,
            token_index,
            tag_index,
            kind_index,
            asset_indices,
            library_indices,
            tag_indices,
            kind_indices,
        }
    }

    pub fn resolve_idx(&self, id_or_path: &str) -> Option<usize> {
        if id_or_path.is_empty() {
            return None;
        }
        if let Some(&idx) = self.by_id.get(id_or_path) {
            return Some(idx);
        }
        if let Some(&idx) = self.by_asset_id.get(id_or_path) {
            return Some(idx);
        }
        if let Some(&idx) = self.by_id.get(&format!("asset:{id_or_path}")) {
            return Some(idx);
        }
        self.by_path.get(&key(id_or_path)).copied()
    }

    pub fn resolve_node(&self, id_or_path: &str) -> Option<&Value> {
        self.resolve_idx(id_or_path).map(|i| &self.data.nodes[i])
    }

    fn compact_asset(&self, node: &Value, extra: Option<Value>) -> Value {
        let mut out = json!({
            "nodeId": node["id"],
            "assetId": node["assetId"],
            "name": node["name"],
            "libraryId": node["libId"],
            "libraryName": node["libraryName"],
            "relPath": node["relPath"],
            "category": node["category"],
            "folder": node["folder"],
            "kind": node["kind"],
            "kinds": node["kinds"],
            "importable": node["importable"],
            "fileCount": node["fileCount"],
            "sizeBytes": node["sizeBytes"],
            "tags": node["tags"],
            "description": node["description"],
            "hasPreview": node["hasPreview"],
            "importableCount": node["importableCount"],
            "importables": node["importables"],
        });
        for field in [
            "containedKinds",
            "containedKindCounts",
            "renderPipelines",
            "packageSummary",
            "entryCount",
        ] {
            if let Some(v) = node.get(field) {
                if !v.is_null() {
                    out[field] = v.clone();
                }
            }
        }
        if let (Some(obj), Some(Value::Object(ex))) = (out.as_object_mut(), extra) {
            for (k, v) in ex {
                obj.insert(k, v);
            }
        }
        out
    }

    fn summarize_node(&self, node: &Value) -> Value {
        json!({
            "id": node["id"],
            "type": node["type"],
            "name": node["name"],
            "rel": node.get("rel").or_else(|| node.get("relPath")).cloned().unwrap_or(Value::Null),
            "assetCount": node.get("assetCount").cloned().unwrap_or(Value::Null),
        })
    }

    pub fn overview(&self) -> Value {
        let libs: Vec<Value> = self
            .library_indices
            .iter()
            .map(|&lidx| {
                let lib = &self.data.nodes[lidx];
                let top_categories: Vec<Value> = self.out_edges[lidx]
                    .iter()
                    .filter_map(|&eidx| {
                        let e = &self.data.edges[eidx];
                        if e.get("type").and_then(Value::as_str) != Some("CONTAINS") {
                            return None;
                        }
                        let to = e.get("to").and_then(Value::as_str)?;
                        let &cidx = self.by_id.get(to)?;
                        let c = &self.data.nodes[cidx];
                        if c.get("type").and_then(Value::as_str) != Some("container") {
                            return None;
                        }
                        Some(json!({
                            "name": c["name"],
                            "rel": c["rel"],
                            "assetCount": c["assetCount"],
                            "kindCounts": c["kindCounts"],
                        }))
                    })
                    .collect();

                let top_tags: Vec<Value> = lib
                    .get("tags")
                    .and_then(Value::as_array)
                    .map(|arr| arr.iter().take(15).cloned().collect())
                    .unwrap_or_default();

                json!({
                    "id": lib["libId"],
                    "nodeId": lib["id"],
                    "name": lib["name"],
                    "path": lib["path"],
                    "assetCount": lib["assetCount"],
                    "fileCount": lib["fileCount"],
                    "sizeBytes": lib["sizeBytes"],
                    "kindCounts": lib["kindCounts"],
                    "topTags": top_tags,
                    "topCategories": top_categories,
                })
            })
            .collect();

        let top_tags: Vec<Value> = self
            .tag_indices
            .iter()
            .take(30)
            .map(|&idx| {
                let t = &self.data.nodes[idx];
                json!({ "name": t["name"], "assetCount": t["assetCount"] })
            })
            .collect();

        let kinds: Vec<Value> = self
            .kind_indices
            .iter()
            .map(|&idx| {
                let k = &self.data.nodes[idx];
                json!({ "name": k["name"], "assetCount": k["assetCount"] })
            })
            .collect();

        json!({
            "version": self.data.version,
            "builtAt": self.data.built_at,
            "stats": self.data.stats,
            "libraries": libs,
            "topTags": top_tags,
            "kinds": kinds,
        })
    }

    pub fn list_directory(&self, library_id: Option<&str>, rel: &str) -> Option<Value> {
        let clean_rel = normalize_rel(rel);
        let Some(lib_id) = library_id.filter(|s| !s.is_empty()) else {
            let libraries: Vec<Value> = self
                .library_indices
                .iter()
                .map(|&idx| {
                    let l = &self.data.nodes[idx];
                    let top_tags: Vec<Value> = l
                        .get("tags")
                        .and_then(Value::as_array)
                        .map(|a| a.iter().take(15).cloned().collect())
                        .unwrap_or_default();
                    json!({
                        "nodeId": l["id"],
                        "id": l["libId"],
                        "name": l["name"],
                        "assetCount": l["assetCount"],
                        "fileCount": l["fileCount"],
                        "sizeBytes": l["sizeBytes"],
                        "kindCounts": l["kindCounts"],
                        "tags": top_tags,
                    })
                })
                .collect();
            return Some(json!({
                "root": true,
                "node": Value::Null,
                "breadcrumbs": [],
                "libraries": libraries,
                "containers": [],
                "assets": [],
            }));
        };

        let node_id = if clean_rel.is_empty() {
            format!("lib:{lib_id}")
        } else {
            format!("dir:{lib_id}:{clean_rel}")
        };
        let &nidx = self.by_id.get(&node_id)?;
        let node = &self.data.nodes[nidx];

        let mut containers = Vec::new();
        let mut assets = Vec::new();
        for &eidx in &self.out_edges[nidx] {
            let e = &self.data.edges[eidx];
            if e.get("type").and_then(Value::as_str) != Some("CONTAINS") {
                continue;
            }
            let Some(to) = e.get("to").and_then(Value::as_str) else { continue };
            let Some(&cidx) = self.by_id.get(to) else { continue };
            let child = &self.data.nodes[cidx];
            match child.get("type").and_then(Value::as_str) {
                Some("container") => {
                    let top_tags: Vec<Value> = child
                        .get("tags")
                        .and_then(Value::as_array)
                        .map(|a| a.iter().take(15).cloned().collect())
                        .unwrap_or_default();
                    containers.push(json!({
                        "nodeId": child["id"],
                        "name": child["name"],
                        "rel": child["rel"],
                        "assetCount": child["assetCount"],
                        "fileCount": child["fileCount"],
                        "sizeBytes": child["sizeBytes"],
                        "kindCounts": child["kindCounts"],
                        "tags": top_tags,
                        "description": child["description"],
                    }));
                }
                Some("asset") => assets.push(self.compact_asset(child, None)),
                _ => {}
            }
        }

        containers.sort_by(|a, b| {
            a["name"].as_str().unwrap_or("").cmp(b["name"].as_str().unwrap_or(""))
        });
        assets.sort_by(|a, b| {
            a["name"].as_str().unwrap_or("").cmp(b["name"].as_str().unwrap_or(""))
        });

        let mut breadcrumbs = Vec::new();
        if let Some(&lidx) = self.by_id.get(&format!("lib:{lib_id}")) {
            let l = &self.data.nodes[lidx];
            breadcrumbs.push(json!({ "nodeId": l["id"], "name": l["name"], "rel": "" }));
        }
        if !clean_rel.is_empty() {
            let mut acc = String::new();
            for part in clean_rel.split('/') {
                acc = if acc.is_empty() {
                    part.to_string()
                } else {
                    format!("{acc}/{part}")
                };
                breadcrumbs.push(json!({
                    "nodeId": format!("dir:{lib_id}:{acc}"),
                    "name": part,
                    "rel": acc,
                }));
            }
        }

        Some(json!({
            "root": false,
            "node": {
                "nodeId": node["id"],
                "type": node["type"],
                "libId": node["libId"],
                "name": node["name"],
                "rel": node.get("rel").cloned().unwrap_or(json!("")),
                "assetCount": node["assetCount"],
                "fileCount": node["fileCount"],
                "sizeBytes": node["sizeBytes"],
                "kindCounts": node["kindCounts"],
                "tags": node["tags"],
                "description": node["description"],
            },
            "breadcrumbs": breadcrumbs,
            "containers": containers,
            "assets": assets,
        }))
    }

    pub fn search(
        &self,
        query: &str,
        tags: &[String],
        kind: &str,
        category: &str,
        library_id: &str,
        importable_only: bool,
        limit: Option<usize>,
        offset: Option<usize>,
    ) -> Value {
        let clean_query = query.trim().to_lowercase();
        let query_tokens = tokenize(&clean_query);
        let clean_kind = kind.trim().to_lowercase();
        let clean_cat = normalize_rel(category).to_lowercase();
        let clean_lib = library_id.trim();
        let capped_limit = limit.unwrap_or(DEFAULT_SEARCH_LIMIT).clamp(1, MAX_SEARCH_LIMIT);
        let safe_offset = offset.unwrap_or(0);

        let mut candidates: Option<HashSet<usize>> = None;
        let mut intersect = |set: &HashSet<usize>| {
            if let Some(cur) = &mut candidates {
                cur.retain(|id| set.contains(id));
            } else {
                candidates = Some(set.clone());
            }
        };

        for tag in tags {
            let t = tag.trim().to_lowercase();
            if t.is_empty() {
                continue;
            }
            if let Some(set) = self.tag_index.get(&t) {
                intersect(set);
            } else {
                intersect(&HashSet::new());
            }
        }

        if !clean_kind.is_empty() {
            if let Some(set) = self.kind_index.get(&clean_kind) {
                intersect(set);
            } else {
                intersect(&HashSet::new());
            }
        }

        for qt in &query_tokens {
            let mut matched = HashSet::new();
            if let Some(exact) = self.token_index.get(qt) {
                matched.extend(exact.iter().copied());
            }
            for (tok, set) in &self.token_index {
                if tok.starts_with(qt.as_str()) {
                    matched.extend(set.iter().copied());
                }
            }
            intersect(&matched);
        }

        let pool: Vec<usize> = match candidates {
            None => self.asset_indices.clone(),
            Some(set) => set
                .into_iter()
                .filter(|&i| self.data.nodes[i].get("type").and_then(Value::as_str) == Some("asset"))
                .collect(),
        };

        let mut scored: Vec<(usize, f64)> = Vec::new();
        for idx in pool {
            let a = &self.data.nodes[idx];
            if !clean_lib.is_empty() && a.get("libId").and_then(Value::as_str) != Some(clean_lib) {
                continue;
            }
            if importable_only && !a.get("importable").and_then(Value::as_bool).unwrap_or(false) {
                continue;
            }
            if !clean_cat.is_empty() {
                let cat = a.get("category").and_then(Value::as_str).unwrap_or("").to_lowercase();
                let rel = a.get("relPath").and_then(Value::as_str).unwrap_or("").to_lowercase();
                let cat_prefix = format!("{clean_cat}/");
                if cat != clean_cat && !cat.starts_with(&cat_prefix) && !rel.starts_with(&cat_prefix) {
                    continue;
                }
            }

            let mut score = 1.0_f64;
            if !clean_query.is_empty() {
                let name = a.get("name").and_then(Value::as_str).unwrap_or("");
                let name_lower = name.to_lowercase();
                if name_lower == clean_query {
                    score += 100.0;
                } else if name_lower.starts_with(&clean_query) {
                    score += 60.0;
                } else if name_lower.contains(&clean_query) {
                    score += 40.0;
                }

                let name_toks: HashSet<String> = tokenize(name).into_iter().collect();
                let tag_set: HashSet<String> = a
                    .get("tags")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let cat_lower = a.get("category").and_then(Value::as_str).unwrap_or("").to_lowercase();
                let desc_lower = a.get("description").and_then(Value::as_str).unwrap_or("").to_lowercase();

                for qt in &query_tokens {
                    if name_toks.contains(qt) {
                        score += 15.0;
                    }
                    if tag_set.contains(qt) {
                        score += 12.0;
                    }
                    if cat_lower.contains(qt) {
                        score += 8.0;
                    }
                    if desc_lower.contains(qt) {
                        score += 5.0;
                    }
                }
            }
            if a.get("importable").and_then(Value::as_bool).unwrap_or(false) {
                score += 0.5;
            }
            scored.push((idx, score));
        }

        scored.sort_by(|x, y| {
            y.1.partial_cmp(&x.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| {
                    let nx = self.data.nodes[x.0].get("name").and_then(Value::as_str).unwrap_or("");
                    let ny = self.data.nodes[y.0].get("name").and_then(Value::as_str).unwrap_or("");
                    nx.cmp(ny)
                })
        });

        let total = scored.len();
        let assets: Vec<Value> = scored
            .into_iter()
            .skip(safe_offset)
            .take(capped_limit)
            .map(|(idx, sc)| {
                let s_round = (sc * 100.0).round() / 100.0;
                self.compact_asset(&self.data.nodes[idx], Some(json!({ "score": s_round })))
            })
            .collect();

        json!({
            "total": total,
            "limit": capped_limit,
            "offset": safe_offset,
            "assets": assets,
        })
    }

    pub fn node_with_neighbors(&self, id_or_path: &str) -> Option<Value> {
        let idx = self.resolve_idx(id_or_path)?;
        let node = &self.data.nodes[idx];

        let out_edges: Vec<Value> = self.out_edges[idx]
            .iter()
            .map(|&eidx| {
                let mut e = self.data.edges[eidx].clone();
                let to = e.get("to").and_then(Value::as_str).unwrap_or("");
                if let Some(&tidx) = self.by_id.get(to) {
                    if let Some(obj) = e.as_object_mut() {
                        obj.insert("targetNode".into(), self.summarize_node(&self.data.nodes[tidx]));
                    }
                }
                e
            })
            .collect();

        let in_edges: Vec<Value> = self.in_edges[idx]
            .iter()
            .map(|&eidx| {
                let mut e = self.data.edges[eidx].clone();
                let from = e.get("from").and_then(Value::as_str).unwrap_or("");
                if let Some(&sidx) = self.by_id.get(from) {
                    if let Some(obj) = e.as_object_mut() {
                        obj.insert("sourceNode".into(), self.summarize_node(&self.data.nodes[sidx]));
                    }
                }
                e
            })
            .collect();

        Some(json!({
            "node": node,
            "outEdges": out_edges,
            "inEdges": in_edges,
        }))
    }

    pub fn traverse(
        &self,
        id: &str,
        depth: Option<usize>,
        edge_types: Option<&[String]>,
        direction: &str,
        limit: Option<usize>,
    ) -> Option<Value> {
        let start = self.resolve_idx(id)?;
        let max_depth = depth.unwrap_or(1).clamp(1, 4);
        let max_nodes = limit.unwrap_or(60).clamp(1, 200);
        let allowed: Option<HashSet<&str>> =
            edge_types.filter(|l| !l.is_empty()).map(|l| l.iter().map(String::as_str).collect());

        let mut visited = HashSet::new();
        visited.insert(start);
        let mut nodes = vec![self.data.nodes[start].clone()];
        let mut edges = Vec::new();
        let mut seen_edges = HashSet::new();
        let mut queue = VecDeque::new();
        queue.push_back((start, 0usize));
        let mut truncated = false;

        while let Some((cur, d)) = queue.pop_front() {
            if d >= max_depth {
                continue;
            }
            let mut candidates: Vec<(usize, usize)> = Vec::new();
            if direction == "out" || direction == "both" {
                for &eidx in &self.out_edges[cur] {
                    let to = self.data.edges[eidx].get("to").and_then(Value::as_str).unwrap_or("");
                    if let Some(&nidx) = self.by_id.get(to) {
                        candidates.push((eidx, nidx));
                    }
                }
            }
            if direction == "in" || direction == "both" {
                for &eidx in &self.in_edges[cur] {
                    let from = self.data.edges[eidx].get("from").and_then(Value::as_str).unwrap_or("");
                    if let Some(&nidx) = self.by_id.get(from) {
                        candidates.push((eidx, nidx));
                    }
                }
            }

            for (eidx, next_idx) in candidates {
                let edge = &self.data.edges[eidx];
                let etype = edge.get("type").and_then(Value::as_str).unwrap_or("");
                if let Some(allow) = &allowed {
                    if !allow.contains(etype) {
                        continue;
                    }
                }
                if seen_edges.insert(eidx) {
                    edges.push(edge.clone());
                }
                if !visited.contains(&next_idx) {
                    if nodes.len() >= max_nodes {
                        truncated = true;
                        continue;
                    }
                    visited.insert(next_idx);
                    nodes.push(self.data.nodes[next_idx].clone());
                    queue.push_back((next_idx, d + 1));
                }
            }
        }

        Some(json!({
            "root": self.data.nodes[start]["id"],
            "depth": max_depth,
            "nodes": nodes,
            "edges": edges,
            "truncated": truncated,
        }))
    }

    pub fn shortest_path(&self, from_id: &str, to_id: &str, max_depth: Option<usize>) -> Value {
        let Some(start) = self.resolve_idx(from_id) else {
            return json!({ "found": false, "length": 0, "path": [] });
        };
        let Some(goal) = self.resolve_idx(to_id) else {
            return json!({ "found": false, "length": 0, "path": [] });
        };
        if start == goal {
            return json!({
                "found": true,
                "length": 0,
                "path": [{ "node": self.summarize_node(&self.data.nodes[start]), "viaEdge": Value::Null }],
            });
        }

        let cap = max_depth.unwrap_or(6).clamp(1, 10);
        let mut visited = HashSet::new();
        visited.insert(start);
        let mut parent: HashMap<usize, (usize, usize)> = HashMap::new();
        let mut queue = VecDeque::new();
        queue.push_back((start, 0usize));

        while let Some((cur, d)) = queue.pop_front() {
            if d >= cap {
                continue;
            }
            let mut neighbors = Vec::new();
            for &eidx in &self.out_edges[cur] {
                let to = self.data.edges[eidx].get("to").and_then(Value::as_str).unwrap_or("");
                if let Some(&nidx) = self.by_id.get(to) {
                    neighbors.push((eidx, nidx));
                }
            }
            for &eidx in &self.in_edges[cur] {
                let from = self.data.edges[eidx].get("from").and_then(Value::as_str).unwrap_or("");
                if let Some(&nidx) = self.by_id.get(from) {
                    neighbors.push((eidx, nidx));
                }
            }

            for (eidx, next_idx) in neighbors {
                if !visited.insert(next_idx) {
                    continue;
                }
                parent.insert(next_idx, (cur, eidx));
                if next_idx == goal {
                    let mut steps = Vec::new();
                    let mut trace = Some(goal);
                    while let Some(node_idx) = trace {
                        let via = parent.get(&node_idx).map(|(_, e)| self.data.edges[*e].clone());
                        steps.push(json!({
                            "node": self.summarize_node(&self.data.nodes[node_idx]),
                            "viaEdge": via.unwrap_or(Value::Null),
                        }));
                        trace = parent.get(&node_idx).map(|(p, _)| *p);
                    }
                    steps.reverse();
                    let length = steps.len().saturating_sub(1);
                    return json!({ "found": true, "length": length, "path": steps });
                }
                queue.push_back((next_idx, d + 1));
            }
        }

        json!({ "found": false, "length": 0, "path": [] })
    }

    pub fn related(&self, id_or_path: &str, limit: Option<usize>) -> Option<Value> {
        let idx = self.resolve_idx(id_or_path)?;
        let node = &self.data.nodes[idx];
        if node.get("type").and_then(Value::as_str) != Some("asset") {
            return None;
        }
        let cap = limit.unwrap_or(10).clamp(1, 50);

        let mut connected: Vec<(usize, &Value)> = Vec::new();
        for &eidx in &self.out_edges[idx] {
            let e = &self.data.edges[eidx];
            if e.get("type").and_then(Value::as_str) == Some("RELATED_TO") {
                if let Some(&other) = e.get("to").and_then(Value::as_str).and_then(|s| self.by_id.get(s)) {
                    connected.push((other, e));
                }
            }
        }
        for &eidx in &self.in_edges[idx] {
            let e = &self.data.edges[eidx];
            if e.get("type").and_then(Value::as_str) == Some("RELATED_TO") {
                if let Some(&other) = e.get("from").and_then(Value::as_str).and_then(|s| self.by_id.get(s)) {
                    connected.push((other, e));
                }
            }
        }

        connected.sort_by(|a, b| {
            let wa = a.1.get("weight").and_then(Value::as_f64).unwrap_or(0.0);
            let wb = b.1.get("weight").and_then(Value::as_f64).unwrap_or(0.0);
            wb.partial_cmp(&wa).unwrap_or(std::cmp::Ordering::Equal)
        });

        let related: Vec<Value> = connected
            .into_iter()
            .take(cap)
            .filter_map(|(other_idx, edge)| {
                let other = &self.data.nodes[other_idx];
                if other.get("type").and_then(Value::as_str) != Some("asset") {
                    return None;
                }
                Some(self.compact_asset(
                    other,
                    Some(json!({
                        "weight": edge["weight"],
                        "reasons": edge.get("reasons").cloned().unwrap_or(json!([])),
                    })),
                ))
            })
            .collect();

        Some(json!({
            "assetId": node["assetId"],
            "nodeId": node["id"],
            "related": related,
        }))
    }
}

fn walk_asset_files(root: &Path, base: &Path, out: &mut Vec<Value>, depth: usize) {
    if out.len() >= 4000 || depth > 12 {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        if out.len() >= 4000 {
            break;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".DS_Store" || name == "Thumbs.db" {
            continue;
        }
        let full = entry.path();
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_dir() {
            walk_asset_files(&full, base, out, depth + 1);
        } else if ft.is_file() {
            let rel = full
                .strip_prefix(base)
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|_| name.clone());
            let ext = Path::new(&name)
                .extension()
                .map(|e| format!(".{}", e.to_string_lossy().to_lowercase()))
                .unwrap_or_default();
            let size_bytes = fs::metadata(&full).map(|m| m.len()).unwrap_or(0);
            out.push(json!({
                "name": name,
                "rel": rel,
                "ext": ext,
                "kind": kind_of_ext(&ext),
                "sizeBytes": size_bytes,
                "readable": SAFE_TEXT_EXTENSIONS.contains(&ext.as_str()),
            }));
        }
    }
}

pub fn list_asset_files_safe(node: Option<&Value>, libraries: &[String]) -> (u16, Value) {
    let Some(asset) = node else {
        return (404, json!({ "ok": false, "error": "asset not found" }));
    };
    if asset.get("type").and_then(Value::as_str) != Some("asset") {
        return (404, json!({ "ok": false, "error": "asset not found" }));
    }
    let Some(folder) = asset.get("folder").and_then(Value::as_str) else {
        return (404, json!({ "ok": false, "error": "asset not found" }));
    };
    if !within_library(folder, libraries) {
        return (403, json!({ "ok": false, "error": "asset outside libraries" }));
    }
    let real_folder = fs::canonicalize(folder).unwrap_or_else(|_| resolve(folder));
    let real_libs: Vec<String> = libraries
        .iter()
        .map(|l| fs::canonicalize(l).unwrap_or_else(|_| resolve(l)).to_string_lossy().to_string())
        .collect();
    if !within_library(&real_folder, &real_libs) {
        return (403, json!({ "ok": false, "error": "asset outside libraries" }));
    }

    let mut files = Vec::new();
    let folder_path = PathBuf::from(folder);
    walk_asset_files(&folder_path, &folder_path, &mut files, 0);

    let mut source = "filesystem";
    if let Some(internal) = asset.get("internalPaths").and_then(Value::as_array) {
        if !internal.is_empty() {
            source = "unitypackage";
            let mut pkg_files = Vec::new();
            for p in internal.iter().filter_map(Value::as_str) {
                let name = p.rsplit('/').next().unwrap_or(p).to_string();
                let ext = Path::new(&name)
                    .extension()
                    .map(|e| format!(".{}", e.to_string_lossy().to_lowercase()))
                    .unwrap_or_default();
                let ext_no_dot = ext.trim_start_matches('.');
                pkg_files.push(json!({
                    "name": name,
                    "rel": p,
                    "path": p,
                    "ext": ext,
                    "kind": is_unity_kind_ext(ext_no_dot),
                    "readable": SAFE_TEXT_EXTENSIONS.contains(&ext.as_str())
                        || name.eq_ignore_ascii_case("readme")
                        || ext == ".shadergraph",
                }));
            }
            files = pkg_files;
        }
    }

    (
        200,
        json!({
            "ok": true,
            "assetId": asset["assetId"],
            "nodeId": asset["id"],
            "name": asset["name"],
            "relPath": asset["relPath"],
            "source": source,
            "fileCount": files.len(),
            "files": files,
        }),
    )
}

pub fn read_asset_file_safe(
    node: Option<&Value>,
    rel_file: &str,
    libraries: &[String],
    max_bytes: Option<usize>,
) -> (u16, Value) {
    let Some(asset) = node else {
        return (404, json!({ "ok": false, "error": "asset not found" }));
    };
    if asset.get("type").and_then(Value::as_str) != Some("asset") {
        return (404, json!({ "ok": false, "error": "asset not found" }));
    }
    let Some(folder) = asset.get("folder").and_then(Value::as_str) else {
        return (404, json!({ "ok": false, "error": "asset not found" }));
    };
    if rel_file.trim().is_empty() {
        return (400, json!({ "ok": false, "error": "missing file path" }));
    }
    if !within_library(folder, libraries) {
        return (403, json!({ "ok": false, "error": "asset outside libraries" }));
    }

    let clean_rel = rel_file.replace('\\', "/");
    let cap = max_bytes.unwrap_or(DEFAULT_READ_BYTES).clamp(1024, MAX_READ_BYTES);

    // Check if the target path is inside a crawled .unitypackage archive.
    if let Some(internal) = asset.get("internalPaths").and_then(Value::as_array) {
        if internal
            .iter()
            .filter_map(Value::as_str)
            .any(|p| p.eq_ignore_ascii_case(clean_rel.trim_matches('/')))
        {
            let ext = Path::new(&clean_rel)
                .extension()
                .map(|e| format!(".{}", e.to_string_lossy().to_lowercase()))
                .unwrap_or_default();
            let base = clean_rel.rsplit('/').next().unwrap_or(&clean_rel);
            let allowed = SAFE_TEXT_EXTENSIONS.contains(&ext.as_str())
                || base.eq_ignore_ascii_case("readme")
                || ext == ".shadergraph";
            if !allowed {
                return (
                    400,
                    json!({ "ok": false, "error": format!("unsupported text file extension: {}", if ext.is_empty() { "(none)" } else { &ext }) }),
                );
            }
            if let Some(imps) = asset.get("importables").and_then(Value::as_array) {
                for imp in imps {
                    let kind = imp.get("kind").and_then(Value::as_str).unwrap_or("");
                    let rel = imp.get("rel").and_then(Value::as_str).unwrap_or("");
                    if kind.eq_ignore_ascii_case("unitypackage") && !rel.is_empty() {
                        let pkg_path = PathBuf::from(folder).join(rel);
                        if pkg_path.is_file() {
                            match read_unitypackage_text_file(&pkg_path, &clean_rel, cap) {
                                Ok((size, truncated, content)) => {
                                    return (
                                        200,
                                        json!({
                                            "ok": true,
                                            "assetId": asset["assetId"],
                                            "source": "unitypackage",
                                            "rel": clean_rel,
                                            "sizeBytes": size,
                                            "truncated": truncated,
                                            "content": content,
                                        }),
                                    );
                                }
                                Err((404, _)) => continue,
                                Err((code, msg)) => {
                                    return (code, json!({ "ok": false, "error": msg }));
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let folder_resolved = resolve(folder);
    let candidate = resolve(folder_resolved.join(rel_file));
    if !candidate.starts_with(&folder_resolved) || candidate == folder_resolved {
        return (403, json!({ "ok": false, "error": "path traversal rejected" }));
    }

    let ext = candidate
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy().to_lowercase()))
        .unwrap_or_default();
    if !SAFE_TEXT_EXTENSIONS.contains(&ext.as_str()) {
        return (
            400,
            json!({ "ok": false, "error": format!("unsupported text file extension: {}", if ext.is_empty() { "(none)" } else { &ext }) }),
        );
    }

    if !candidate.exists() {
        return (404, json!({ "ok": false, "error": "file not found" }));
    }

    let real_folder = fs::canonicalize(&folder_resolved).unwrap_or_else(|_| folder_resolved.clone());
    let real_target = match fs::canonicalize(&candidate) {
        Ok(p) => p,
        Err(_) => return (404, json!({ "ok": false, "error": "file not found" })),
    };
    let real_libs: Vec<String> = libraries
        .iter()
        .map(|l| fs::canonicalize(l).unwrap_or_else(|_| resolve(l)).to_string_lossy().to_string())
        .collect();
    if !real_target.starts_with(&real_folder) || !within_library(&real_target, &real_libs) {
        return (403, json!({ "ok": false, "error": "path outside asset folder" }));
    }

    let Ok(meta) = fs::metadata(&real_target) else {
        return (404, json!({ "ok": false, "error": "file not found" }));
    };
    if !meta.is_file() {
        return (400, json!({ "ok": false, "error": "target is not a file" }));
    }

    let cap = max_bytes.unwrap_or(DEFAULT_READ_BYTES).clamp(1024, MAX_READ_BYTES);
    let read_len = (meta.len() as usize).min(cap);
    let mut buf = vec![0u8; read_len];
    let Ok(mut file) = fs::File::open(&real_target) else {
        return (404, json!({ "ok": false, "error": "file not found" }));
    };
    if file.read_exact(&mut buf).is_err() {
        return (500, json!({ "ok": false, "error": "failed to read file" }));
    }

    let sample_len = read_len.min(4096);
    if buf[..sample_len].contains(&0u8) {
        return (415, json!({ "ok": false, "error": "binary file cannot be read as text" }));
    }

    let rel = candidate
        .strip_prefix(&folder_resolved)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| rel_file.replace('\\', "/"));

    (
        200,
        json!({
            "ok": true,
            "assetId": asset["assetId"],
            "rel": rel,
            "sizeBytes": meta.len(),
            "truncated": meta.len() as usize > cap,
            "content": String::from_utf8_lossy(&buf).to_string(),
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::scan_library;

    #[test]
    fn builds_graph_searches_traverses_and_reads_safely() {
        let dir = tempfile::tempdir().unwrap();
        let lib_root = dir.path().join("MyAssets");
        let chair = lib_root.join("3d/Props/Furniture/Chair");
        let vase = lib_root.join("3d/Props/Furniture/Vase");
        fs::create_dir_all(&chair).unwrap();
        fs::create_dir_all(&vase).unwrap();
        fs::write(chair.join("preview.png"), b"png").unwrap();
        fs::write(chair.join("chair.fbx"), b"fbx").unwrap();
        fs::write(chair.join("ChairController.cs"), b"public class ChairController {}").unwrap();
        fs::write(chair.join("bin.prefab"), [0u8, 1, 2, 3]).unwrap();
        fs::write(vase.join("preview.jpg"), b"jpg").unwrap();
        fs::write(vase.join("vase.obj"), b"obj").unwrap();

        let mut tags = HashMap::new();
        tags.insert(key(&chair), vec!["wood".into(), "furniture".into()]);
        tags.insert(key(&vase), vec!["ceramic".into(), "furniture".into()]);

        let lib = crate::library::LibraryEntry {
            id: "lib1".into(),
            name: "MyAssets".into(),
            path: key(&lib_root),
        };
        let scan = scan_library(
            &lib,
            &|p| tags.get(&key(p)).cloned().unwrap_or_default(),
            &|_| String::new(),
        );
        let data = build_graph_data(&[scan]);
        let idx = KnowledgeIndex::from_data(data);

        let ov = idx.overview();
        assert_eq!(ov["stats"]["assets"], 2);
        assert!(ov["stats"]["nodeCount"].as_u64().unwrap() > 4);

        let search = idx.search("chair", &[], "mesh", "", "", false, None, None);
        assert_eq!(search["total"], 1);
        let chair_node_id = search["assets"][0]["nodeId"].as_str().unwrap().to_string();

        let rel = idx.related(&chair_node_id, Some(5)).unwrap();
        assert_eq!(rel["related"][0]["name"], "Vase");

        let dir_res = idx.list_directory(Some("lib1"), "3d/Props/Furniture").unwrap();
        assert_eq!(dir_res["assets"].as_array().unwrap().len(), 2);

        let libs = vec![key(&lib_root)];
        let (st, files) = list_asset_files_safe(idx.resolve_node(&chair_node_id), &libs);
        assert_eq!(st, 200);
        assert!(files["files"].as_array().unwrap().len() >= 4);

        let (rst, content) = read_asset_file_safe(idx.resolve_node(&chair_node_id), "ChairController.cs", &libs, None);
        assert_eq!(rst, 200);
        assert!(content["content"].as_str().unwrap().contains("ChairController"));

        let (tst, _) = read_asset_file_safe(idx.resolve_node(&chair_node_id), "../Vase/vase.obj", &libs, None);
        assert_eq!(tst, 403);

        let (bst, _) = read_asset_file_safe(idx.resolve_node(&chair_node_id), "bin.prefab", &libs, None);
        assert_eq!(bst, 415);
    }
}
