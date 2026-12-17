use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::paths::rel_path;
use crate::time::now_iso;

pub const CACHE_DIR_NAME: &str = ".polyvault";
pub const CACHE_FILE_NAME: &str = "package-cache.json";
pub const CACHE_SCHEMA_VERSION: u32 = 1;

const MAX_PATHNAME_BYTES: u64 = 16 * 1024;
const MAX_DOC_BYTES: u64 = 64 * 1024;
const MAX_INTERNAL_PATHS: usize = 20_000;
const MAX_README_CHARS: usize = 1500;
const MAX_SAMPLE_FILES: usize = 20;
const MAX_TOP_FOLDERS: usize = 10;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct FolderStat {
    pub path: String,
    pub count: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct UnityPackageInfo {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub display_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub version: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub unity: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keywords: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dependencies: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub assemblies: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct PackageSummary {
    pub entry_count: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub contained_kinds: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub contained_kind_counts: BTreeMap<String, u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub top_folders: Vec<FolderStat>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub render_pipelines: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unity_info: Option<UnityPackageInfo>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub readme_excerpt: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sample_files: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PackageCacheEntry {
    pub rel_path: String,
    pub size_bytes: u64,
    pub modified_ms: u128,
    pub valid: bool,
    pub crawled_at: String,
    #[serde(default)]
    pub tags_seeded: bool,
    pub summary: PackageSummary,
    #[serde(default)]
    pub internal_paths: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PackageCacheFile {
    pub schema_version: u32,
    #[serde(default)]
    pub entries: BTreeMap<String, PackageCacheEntry>,
}

impl Default for PackageCacheFile {
    fn default() -> Self {
        Self {
            schema_version: CACHE_SCHEMA_VERSION,
            entries: BTreeMap::new(),
        }
    }
}

#[derive(Default)]
pub struct DocInputs {
    pub package_json: Option<String>,
    pub readme: Option<String>,
    pub asmdefs: Vec<String>,
}

pub fn cache_file_path(library_root: &Path) -> PathBuf {
    library_root.join(CACHE_DIR_NAME).join(CACHE_FILE_NAME)
}

pub fn load_library_cache(library_root: &Path) -> PackageCacheFile {
    let path = cache_file_path(library_root);
    let Ok(raw) = fs::read_to_string(&path) else {
        return PackageCacheFile::default();
    };
    match serde_json::from_str::<PackageCacheFile>(&raw) {
        Ok(cache) if cache.schema_version == CACHE_SCHEMA_VERSION => cache,
        _ => PackageCacheFile::default(),
    }
}

/// Writes the cache inside `<library_root>/.polyvault/package-cache.json`.
/// Fails gracefully (without panic or scan error) on read-only libraries/drives.
pub fn save_library_cache(library_root: &Path, cache: &PackageCacheFile) -> bool {
    let path = cache_file_path(library_root);
    let Some(dir) = path.parent() else {
        return false;
    };
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let tmp = path.with_extension("json.tmp");
    let Ok(body) = serde_json::to_string_pretty(cache) else {
        return false;
    };
    if fs::write(&tmp, body).is_err() {
        return false;
    }
    if fs::rename(&tmp, &path).is_err() {
        let _ = fs::remove_file(&tmp);
        return false;
    }
    true
}

pub fn file_fingerprint(path: &Path) -> Option<(u64, u128)> {
    let meta = fs::metadata(path).ok()?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    Some((meta.len(), modified_ms))
}

pub fn cache_key_for_file(library_root: &Path, file_path: &Path) -> String {
    rel_path(library_root, file_path)
}

pub fn cache_key_for_folder(library_root: &Path, folder_path: &Path) -> String {
    format!("folder:{}", rel_path(library_root, folder_path))
}

pub fn is_unity_kind_ext(ext_no_dot: &str) -> &'static str {
    match ext_no_dot.to_ascii_lowercase().as_str() {
        "prefab" => "prefab",
        "unity" | "scene" => "scene",
        "shader" | "shadergraph" | "shadersubgraph" | "cginc" | "hlsl" | "compute" => "shader",
        "cs" | "dll" | "asmdef" | "asmref" => "script",
        "fbx" | "obj" | "glb" | "gltf" | "blend" | "dae" | "3ds" | "dxf" | "stl" | "max"
        | "c4d" | "mb" | "ma" | "abc" | "x" | "lwo" | "lws" | "ply" => "mesh",
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "tga" | "psd" | "tif" | "tiff" | "bmp"
        | "exr" | "hdr" | "dds" | "ktx" | "pvr" | "svg" => "texture",
        "mat" | "mtl" | "physicmaterial" | "physicsmaterial" => "material",
        "wav" | "mp3" | "ogg" | "aif" | "aiff" | "flac" | "xm" | "mod" | "it" | "s3m" => "audio",
        "mp4" | "mov" | "avi" | "webm" | "m4v" | "mpg" | "mpeg" | "asf" | "wmv" => "video",
        "anim" | "controller" | "overridecontroller" | "playable" | "mask" | "bvh" | "htr" => {
            "animation"
        }
        "ttf" | "otf" | "dfont" => "font",
        "asset" | "lighting" | "rendertexture" | "spriteatlas" | "mixer" | "flare" | "halo" => {
            "asset"
        }
        "unitypackage" => "unitypackage",
        _ => "other",
    }
}

fn ext_no_dot(path: &str) -> String {
    Path::new(path)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn file_name_only(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn is_meta_file(path: &str) -> bool {
    file_name_only(path).to_ascii_lowercase().ends_with(".meta")
}

fn is_package_json(path: &str) -> bool {
    file_name_only(path).eq_ignore_ascii_case("package.json")
}

fn is_readme(path: &str) -> bool {
    let lower = file_name_only(path).to_ascii_lowercase();
    lower == "readme"
        || lower.starts_with("readme.")
        || lower == "documentation"
        || lower.starts_with("documentation.")
}

fn is_asmdef(path: &str) -> bool {
    file_name_only(path).to_ascii_lowercase().ends_with(".asmdef")
}

fn parse_unity_info(docs: &DocInputs) -> Option<UnityPackageInfo> {
    let mut info = UnityPackageInfo::default();
    let mut has_any = false;

    if let Some(raw) = &docs.package_json {
        if let Ok(val) = serde_json::from_str::<Value>(raw) {
            if let Some(v) = val.get("name").and_then(Value::as_str) {
                info.name = v.trim().to_string();
                has_any = true;
            }
            if let Some(v) = val.get("displayName").and_then(Value::as_str) {
                info.display_name = v.trim().to_string();
                has_any = true;
            }
            if let Some(v) = val.get("version").and_then(Value::as_str) {
                info.version = v.trim().to_string();
            }
            if let Some(v) = val.get("unity").and_then(Value::as_str) {
                info.unity = v.trim().to_string();
            }
            if let Some(v) = val.get("description").and_then(Value::as_str) {
                info.description = v.trim().chars().take(1000).collect();
                if !info.description.is_empty() {
                    has_any = true;
                }
            }
            if let Some(list) = val.get("keywords").and_then(Value::as_array) {
                info.keywords = list
                    .iter()
                    .filter_map(Value::as_str)
                    .map(|s| s.trim().to_lowercase())
                    .filter(|s| !s.is_empty())
                    .take(24)
                    .collect();
                if !info.keywords.is_empty() {
                    has_any = true;
                }
            }
            if let Some(deps) = val.get("dependencies").and_then(Value::as_object) {
                info.dependencies = deps.keys().take(32).cloned().collect();
                if !info.dependencies.is_empty() {
                    has_any = true;
                }
            }
        }
    }

    let mut assemblies = BTreeSet::new();
    for raw in &docs.asmdefs {
        if let Ok(val) = serde_json::from_str::<Value>(raw) {
            if let Some(name) = val.get("name").and_then(Value::as_str) {
                let trimmed = name.trim();
                if !trimmed.is_empty() {
                    assemblies.insert(trimmed.to_string());
                    has_any = true;
                }
            }
        }
    }
    info.assemblies = assemblies.into_iter().collect();

    if has_any {
        Some(info)
    } else {
        None
    }
}

fn clean_readme_excerpt(raw: &str) -> String {
    raw.lines()
        .map(str::trim_end)
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .chars()
        .take(MAX_README_CHARS)
        .collect()
}

fn detect_render_pipelines(
    paths: &[String],
    unity_info: Option<&UnityPackageInfo>,
    readme: &str,
    package_name_hint: &str,
) -> Vec<String> {
    let mut found = BTreeSet::new();

    let mut scan_text = |text: &str| {
        let lower = text.to_ascii_lowercase();
        if lower.contains("com.unity.render-pipelines.universal")
            || lower.contains("universalrenderpipeline")
            || lower.contains("universal rp")
            || lower.split(|c: char| !c.is_ascii_alphanumeric()).any(|t| t == "urp")
        {
            found.insert("URP".to_string());
        }
        if lower.contains("com.unity.render-pipelines.high-definition")
            || lower.contains("hdrenderpipeline")
            || lower.contains("high definition rp")
            || lower.split(|c: char| !c.is_ascii_alphanumeric()).any(|t| t == "hdrp")
        {
            found.insert("HDRP".to_string());
        }
        if lower.contains("built-in")
            || lower.contains("builtin")
            || lower.contains("birp")
        {
            found.insert("Built-in".to_string());
        }
    };

    scan_text(package_name_hint);
    scan_text(readme);
    if let Some(info) = unity_info {
        for dep in &info.dependencies {
            scan_text(dep);
        }
        scan_text(&info.description);
        scan_text(&info.display_name);
    }
    for p in paths {
        scan_text(p);
    }

    found.into_iter().collect()
}

fn sample_priority(kind: &str) -> u8 {
    match kind {
        "scene" => 0,
        "prefab" => 1,
        "shader" => 2,
        "script" => 3,
        "mesh" => 4,
        "material" => 5,
        "audio" => 6,
        "animation" => 7,
        "texture" => 8,
        _ => 9,
    }
}

fn folder_bucket(path: &str) -> String {
    let normalized = path.trim_matches('/');
    let parts: Vec<&str> = normalized.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() <= 1 {
        return normalized.to_string();
    }
    let take_n = if parts[0].eq_ignore_ascii_case("Assets") || parts[0].eq_ignore_ascii_case("Packages")
    {
        parts.len().min(3)
    } else {
        parts.len().min(2)
    };
    let dir_parts = if take_n == parts.len() {
        &parts[..parts.len() - 1]
    } else {
        &parts[..take_n]
    };
    dir_parts.join("/")
}

pub fn summarize_paths(
    raw_paths: &[String],
    docs: &DocInputs,
    package_name_hint: &str,
) -> PackageSummary {
    let mut kinds_set = BTreeSet::new();
    let mut kind_counts: BTreeMap<String, u32> = BTreeMap::new();
    let mut folder_counts: HashMap<String, u32> = HashMap::new();
    let mut candidates: Vec<(u8, String)> = Vec::new();
    let mut entry_count = 0usize;

    for raw in raw_paths {
        let p = raw.replace('\\', "/");
        let trimmed = p.trim_matches('/');
        if trimmed.is_empty() || is_meta_file(trimmed) {
            continue;
        }
        entry_count += 1;

        let ext = ext_no_dot(trimmed);
        let kind = is_unity_kind_ext(&ext);
        if kind != "other" && kind != "unitypackage" {
            kinds_set.insert(kind.to_string());
            *kind_counts.entry(kind.to_string()).or_insert(0) += 1;
        }

        let bucket = folder_bucket(trimmed);
        if !bucket.is_empty() {
            *folder_counts.entry(bucket).or_insert(0) += 1;
        }

        candidates.push((sample_priority(kind), trimmed.to_string()));
    }

    let mut top_folders: Vec<FolderStat> = folder_counts
        .into_iter()
        .map(|(path, count)| FolderStat { path, count })
        .collect();
    top_folders.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.path.cmp(&b.path)));
    top_folders.truncate(MAX_TOP_FOLDERS);

    candidates.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let sample_files: Vec<String> = candidates
        .into_iter()
        .take(MAX_SAMPLE_FILES)
        .map(|(_, p)| p)
        .collect();

    let unity_info = parse_unity_info(docs);
    let readme_excerpt = docs
        .readme
        .as_deref()
        .map(clean_readme_excerpt)
        .unwrap_or_default();
    let render_pipelines = detect_render_pipelines(
        raw_paths,
        unity_info.as_ref(),
        &readme_excerpt,
        package_name_hint,
    );

    PackageSummary {
        entry_count,
        contained_kinds: kinds_set.into_iter().collect(),
        contained_kind_counts: kind_counts,
        top_folders,
        render_pipelines,
        unity_info,
        readme_excerpt,
        sample_files,
    }
}

// ---------------------------------------------------------------------------
// Streaming tar / gzip reader for .unitypackage
// ---------------------------------------------------------------------------

fn verify_tar_checksum(block: &[u8; 512]) -> bool {
    let field = &block[148..156];
    let raw = String::from_utf8_lossy(field);
    let trimmed = raw.trim_matches(|c: char| c == '\0' || c.is_ascii_whitespace());
    let Ok(expected) = u32::from_str_radix(trimmed, 8) else {
        return false;
    };
    let unsigned_sum: u32 = block
        .iter()
        .enumerate()
        .map(|(i, &b)| if (148..156).contains(&i) { b' ' as u32 } else { b as u32 })
        .sum();
    if unsigned_sum == expected {
        return true;
    }
    let signed_sum: i32 = block
        .iter()
        .enumerate()
        .map(|(i, &b)| {
            if (148..156).contains(&i) {
                b' ' as i32
            } else {
                (b as i8) as i32
            }
        })
        .sum();
    signed_sum as u32 == expected
}

fn parse_tar_size(field: &[u8]) -> Option<u64> {
    if field.is_empty() {
        return Some(0);
    }
    if field[0] & 0x80 != 0 {
        if field[0] & 0x40 != 0 {
            return None;
        }
        let mut acc: u64 = (field[0] & 0x7f) as u64;
        for &b in &field[1..] {
            acc = acc.checked_shl(8)?.checked_add(b as u64)?;
        }
        return Some(acc);
    }
    let raw = String::from_utf8_lossy(field);
    let trimmed = raw.trim_matches(|c: char| c == '\0' || c.is_ascii_whitespace());
    if trimmed.is_empty() {
        Some(0)
    } else {
        u64::from_str_radix(trimmed, 8).ok()
    }
}

fn trim_cstr(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).to_string()
}

fn parse_pax_path(data: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(data);
    for line in text.lines() {
        let Some((_len, rest)) = line.split_once(' ') else {
            continue;
        };
        if let Some(val) = rest.strip_prefix("path=") {
            let trimmed = val.trim_end_matches('\n').trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn read_header_block(reader: &mut dyn Read) -> io::Result<Option<[u8; 512]>> {
    let mut block = [0u8; 512];
    let mut offset = 0usize;
    while offset < 512 {
        match reader.read(&mut block[offset..]) {
            Ok(0) => {
                if offset == 0 {
                    return Ok(None);
                }
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "truncated tar header",
                ));
            }
            Ok(n) => offset += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    if block.iter().all(|&b| b == 0) {
        return Ok(None);
    }
    Ok(Some(block))
}

fn skip_exact(reader: &mut dyn Read, bytes: u64) -> io::Result<()> {
    if bytes == 0 {
        return Ok(());
    }
    let copied = io::copy(&mut reader.take(bytes), &mut io::sink())?;
    if copied < bytes {
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "unexpected eof while skipping tar payload",
        ));
    }
    Ok(())
}

fn read_bounded(reader: &mut dyn Read, size: u64, cap: u64) -> io::Result<Vec<u8>> {
    let to_read = size.min(cap) as usize;
    let mut buf = vec![0u8; to_read];
    let mut offset = 0usize;
    while offset < to_read {
        match reader.read(&mut buf[offset..]) {
            Ok(0) => {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "unexpected eof reading tar entry",
                ));
            }
            Ok(n) => offset += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    if size > cap {
        skip_exact(reader, size - cap)?;
    }
    Ok(buf)
}

fn open_package_stream(path: &Path) -> io::Result<Box<dyn Read>> {
    let mut file = File::open(path)?;
    let mut magic = [0u8; 2];
    let n = file.read(&mut magic)?;
    file.seek(SeekFrom::Start(0))?;
    if n == 2 && magic == [0x1f, 0x8b] {
        Ok(Box::new(GzDecoder::new(BufReader::new(file))))
    } else {
        Ok(Box::new(BufReader::new(file)))
    }
}

fn split_unitypackage_entry(entry_name: &str) -> Option<(String, String)> {
    let normalized = entry_name
        .replace('\\', "/")
        .trim_start_matches("./")
        .trim_matches('/')
        .to_string();
    let mut parts: Vec<&str> = normalized.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() < 2 {
        return None;
    }
    let leaf = parts.pop()?.to_ascii_lowercase();
    let guid = parts.pop()?.to_string();
    if guid.is_empty() {
        return None;
    }
    Some((guid, leaf))
}

fn walk_tar_entries(
    path: &Path,
    mut on_entry: impl FnMut(&str, u64, &mut dyn Read) -> io::Result<bool>,
) -> Result<bool, String> {
    let mut reader = open_package_stream(path).map_err(|e| e.to_string())?;
    let mut saw_valid_header = false;
    let mut next_long_name: Option<String> = None;

    while let Some(block) = read_header_block(reader.as_mut()).map_err(|e| e.to_string())? {
        if !verify_tar_checksum(&block) {
            if !saw_valid_header {
                return Ok(false);
            }
            break;
        }
        saw_valid_header = true;

        let Some(size) = parse_tar_size(&block[124..136]) else {
            break;
        };
        let typeflag = block[156];
        let pad = (512 - (size % 512)) % 512;

        if typeflag == b'L' {
            let data = read_bounded(reader.as_mut(), size, MAX_PATHNAME_BYTES)
                .map_err(|e| e.to_string())?;
            next_long_name = Some(trim_cstr(&data));
            skip_exact(reader.as_mut(), pad).map_err(|e| e.to_string())?;
            continue;
        }
        if typeflag == b'x' || typeflag == b'g' {
            let data = read_bounded(reader.as_mut(), size, MAX_PATHNAME_BYTES)
                .map_err(|e| e.to_string())?;
            if typeflag == b'x' {
                if let Some(p) = parse_pax_path(&data) {
                    next_long_name = Some(p);
                }
            }
            skip_exact(reader.as_mut(), pad).map_err(|e| e.to_string())?;
            continue;
        }

        let name = if let Some(long_name) = next_long_name.take() {
            long_name
        } else {
            let short = trim_cstr(&block[0..100]);
            let prefix = trim_cstr(&block[345..500]);
            if prefix.is_empty() {
                short
            } else {
                format!("{prefix}/{short}")
            }
        };

        let is_file = typeflag == 0 || typeflag == b'0';
        let mut consumed = false;
        if is_file {
            let mut take = reader.as_mut().take(size);
            consumed = on_entry(&name, size, &mut take).map_err(|e| e.to_string())?;
            let remaining = take.limit();
            if remaining > 0 {
                skip_exact(reader.as_mut(), remaining).map_err(|e| e.to_string())?;
            }
        } else {
            skip_exact(reader.as_mut(), size).map_err(|e| e.to_string())?;
        }

        skip_exact(reader.as_mut(), pad).map_err(|e| e.to_string())?;
        let _ = consumed;
    }

    Ok(saw_valid_header)
}

fn parse_pathname_payload(raw: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(raw);
    let first = text
        .split(['\r', '\n'])
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    let clean = first.replace('\\', "/").trim_matches('/').to_string();
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

pub fn crawl_unitypackage(library_root: &Path, pkg_path: &Path) -> PackageCacheEntry {
    let (size_bytes, modified_ms) = file_fingerprint(pkg_path).unwrap_or((0, 0));
    let rel = cache_key_for_file(library_root, pkg_path);
    let pkg_name_hint = pkg_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();

    let mut guid_paths: HashMap<String, String> = HashMap::new();
    let mut guid_asset_sizes: HashMap<String, u64> = HashMap::new();

    let pass1_ok = walk_tar_entries(pkg_path, |entry_name, size, entry_reader| {
        let Some((guid, leaf)) = split_unitypackage_entry(entry_name) else {
            return Ok(false);
        };
        if leaf == "pathname" && size <= MAX_PATHNAME_BYTES {
            let mut buf = Vec::with_capacity(size as usize);
            entry_reader.read_to_end(&mut buf)?;
            if let Some(asset_path) = parse_pathname_payload(&buf) {
                guid_paths.insert(guid, asset_path);
            }
            return Ok(true);
        }
        if leaf == "asset" {
            guid_asset_sizes.insert(guid, size);
        }
        Ok(false)
    });

    let valid = matches!(pass1_ok, Ok(true)) && !guid_paths.is_empty();
    if !valid {
        return PackageCacheEntry {
            rel_path: rel,
            size_bytes,
            modified_ms,
            valid: false,
            crawled_at: now_iso(),
            tags_seeded: false,
            summary: PackageSummary::default(),
            internal_paths: Vec::new(),
        };
    }

    // Identify small manifest/doc files for a targeted second streaming pass.
    let mut wanted_docs: HashMap<String, String> = HashMap::new();
    let mut pkg_json_pick: Option<(usize, String, String)> = None;
    let mut readme_picks: Vec<(usize, String, String)> = Vec::new();
    let mut asmdef_count = 0usize;

    for (guid, asset_path) in &guid_paths {
        let size = guid_asset_sizes.get(guid).copied().unwrap_or(u64::MAX);
        if size == 0 || size > MAX_DOC_BYTES {
            continue;
        }
        let depth = asset_path.matches('/').count();
        if is_package_json(asset_path) {
            let better = pkg_json_pick
                .as_ref()
                .map(|(d, _, _)| depth < *d)
                .unwrap_or(true);
            if better {
                pkg_json_pick = Some((depth, guid.clone(), asset_path.clone()));
            }
        } else if is_readme(asset_path) {
            readme_picks.push((depth, guid.clone(), asset_path.clone()));
        } else if is_asmdef(asset_path) && asmdef_count < 8 {
            wanted_docs.insert(guid.clone(), asset_path.clone());
            asmdef_count += 1;
        }
    }

    if let Some((_, guid, path)) = pkg_json_pick {
        wanted_docs.insert(guid, path);
    }
    readme_picks.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.2.cmp(&b.2)));
    for (_, guid, path) in readme_picks.into_iter().take(2) {
        wanted_docs.insert(guid, path);
    }

    let mut docs = DocInputs::default();
    if !wanted_docs.is_empty() {
        let _ = walk_tar_entries(pkg_path, |entry_name, size, entry_reader| {
            let Some((guid, leaf)) = split_unitypackage_entry(entry_name) else {
                return Ok(false);
            };
            if leaf != "asset" || size > MAX_DOC_BYTES {
                return Ok(false);
            }
            let Some(asset_path) = wanted_docs.get(&guid) else {
                return Ok(false);
            };
            let mut buf = Vec::with_capacity(size as usize);
            entry_reader.read_to_end(&mut buf)?;
            let text = String::from_utf8_lossy(&buf).to_string();
            if is_package_json(asset_path) && docs.package_json.is_none() {
                docs.package_json = Some(text);
            } else if is_readme(asset_path) && docs.readme.is_none() {
                docs.readme = Some(text);
            } else if is_asmdef(asset_path) {
                docs.asmdefs.push(text);
            }
            Ok(true)
        });
    }

    let mut internal_paths: Vec<String> = guid_paths
        .into_values()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    internal_paths.sort();
    internal_paths.truncate(MAX_INTERNAL_PATHS);

    let summary = summarize_paths(&internal_paths, &docs, &pkg_name_hint);

    PackageCacheEntry {
        rel_path: rel,
        size_bytes,
        modified_ms,
        valid: true,
        crawled_at: now_iso(),
        tags_seeded: false,
        summary,
        internal_paths,
    }
}

/// Streams a single text/manifest/script file from inside a `.unitypackage`
/// without extracting the archive to disk. Returns `(size_bytes, truncated, content)`.
pub fn read_unitypackage_text_file(
    pkg_path: &Path,
    target_internal_path: &str,
    max_bytes: usize,
) -> Result<(u64, bool, String), (u16, String)> {
    let clean_target = target_internal_path
        .replace('\\', "/")
        .trim_start_matches("./")
        .trim_matches('/')
        .to_string();
    if clean_target.is_empty() {
        return Err((400, "missing file path".to_string()));
    }

    let mut matched_guid: Option<String> = None;
    let mut matched_size: u64 = 0;

    let pass1 = walk_tar_entries(pkg_path, |entry_name, size, entry_reader| {
        let Some((guid, leaf)) = split_unitypackage_entry(entry_name) else {
            return Ok(false);
        };
        if leaf == "pathname" && size <= MAX_PATHNAME_BYTES {
            let mut buf = Vec::with_capacity(size as usize);
            entry_reader.read_to_end(&mut buf)?;
            if let Some(asset_path) = parse_pathname_payload(&buf) {
                if asset_path.eq_ignore_ascii_case(&clean_target) {
                    matched_guid = Some(guid);
                }
            }
            return Ok(true);
        }
        Ok(false)
    });

    if let Err(err) = pass1 {
        return Err((500, format!("failed to inspect unitypackage: {err}")));
    }

    let Some(target_guid) = matched_guid else {
        return Err((404, "file not found in unitypackage".to_string()));
    };

    let mut payload_buf: Option<Vec<u8>> = None;
    let pass2 = walk_tar_entries(pkg_path, |entry_name, size, entry_reader| {
        let Some((guid, leaf)) = split_unitypackage_entry(entry_name) else {
            return Ok(false);
        };
        if guid != target_guid || leaf != "asset" {
            return Ok(false);
        }
        matched_size = size;
        let to_read = (size as usize).min(max_bytes);
        let mut buf = vec![0u8; to_read];
        let mut filled = 0usize;
        while filled < to_read {
            match entry_reader.read(&mut buf[filled..]) {
                Ok(0) => break,
                Ok(n) => filled += n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            }
        }
        buf.truncate(filled);
        payload_buf = Some(buf);
        Ok(true)
    });

    if let Err(err) = pass2 {
        return Err((500, format!("failed to read unitypackage entry: {err}")));
    }

    let Some(buf) = payload_buf else {
        return Err((404, "asset payload missing in unitypackage".to_string()));
    };

    let sample_len = buf.len().min(4096);
    if buf[..sample_len].contains(&0u8) {
        return Err((415, "binary file cannot be read as text".to_string()));
    }

    Ok((
        matched_size,
        matched_size as usize > max_bytes,
        String::from_utf8_lossy(&buf).to_string(),
    ))
}

pub fn crawl_folder_manifest(
    library_root: &Path,
    folder_path: &Path,
    rel_files: &[String],
    disk_files: &[PathBuf],
    size_bytes: u64,
    modified_ms: u128,
) -> PackageCacheEntry {
    let mut docs = DocInputs::default();
    let mut asmdef_count = 0usize;

    for disk_path in disk_files {
        let name = disk_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let Ok(meta) = fs::metadata(disk_path) else {
            continue;
        };
        if meta.len() == 0 || meta.len() > MAX_DOC_BYTES {
            continue;
        }
        if is_package_json(&name) && docs.package_json.is_none() {
            if let Ok(text) = fs::read_to_string(disk_path) {
                docs.package_json = Some(text);
            }
        } else if is_readme(&name) && docs.readme.is_none() {
            if let Ok(text) = fs::read_to_string(disk_path) {
                docs.readme = Some(text);
            }
        } else if is_asmdef(&name) && asmdef_count < 8 {
            if let Ok(text) = fs::read_to_string(disk_path) {
                docs.asmdefs.push(text);
                asmdef_count += 1;
            }
        }
    }

    let hint = folder_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let summary = summarize_paths(rel_files, &docs, &hint);

    PackageCacheEntry {
        rel_path: cache_key_for_folder(library_root, folder_path),
        size_bytes,
        modified_ms,
        valid: true,
        crawled_at: now_iso(),
        tags_seeded: false,
        summary,
        internal_paths: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use std::io::Write;

    fn tar_header(name: &str, size: usize) -> [u8; 512] {
        let mut hdr = [0u8; 512];
        let name_bytes = name.as_bytes();
        let copy_len = name_bytes.len().min(100);
        hdr[..copy_len].copy_from_slice(&name_bytes[..copy_len]);
        hdr[100..108].copy_from_slice(b"0000644\0");
        hdr[108..116].copy_from_slice(b"0000000\0");
        hdr[116..124].copy_from_slice(b"0000000\0");
        let size_oct = format!("{size:011o}\0");
        hdr[124..136].copy_from_slice(size_oct.as_bytes());
        hdr[136..148].copy_from_slice(b"00000000000\0");
        hdr[148..156].copy_from_slice(b"        ");
        hdr[156] = b'0';
        hdr[257..263].copy_from_slice(b"ustar\0");
        hdr[263..265].copy_from_slice(b"00");
        let sum: u32 = hdr.iter().map(|&b| b as u32).sum();
        let chk = format!("{sum:06o}\0 ");
        hdr[148..156].copy_from_slice(chk.as_bytes());
        hdr
    }

    pub fn build_unitypackage(entries: &[(&str, &str, &[u8])]) -> Vec<u8> {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        for (guid, unity_path, payload) in entries {
            let asset_name = format!("{guid}/asset");
            encoder.write_all(&tar_header(&asset_name, payload.len())).unwrap();
            encoder.write_all(payload).unwrap();
            let pad = (512 - (payload.len() % 512)) % 512;
            if pad > 0 {
                encoder.write_all(&vec![0u8; pad]).unwrap();
            }

            let pathname_name = format!("{guid}/pathname");
            let path_bytes = unity_path.as_bytes();
            encoder
                .write_all(&tar_header(&pathname_name, path_bytes.len()))
                .unwrap();
            encoder.write_all(path_bytes).unwrap();
            let pad = (512 - (path_bytes.len() % 512)) % 512;
            if pad > 0 {
                encoder.write_all(&vec![0u8; pad]).unwrap();
            }
        }
        encoder.write_all(&[0u8; 1024]).unwrap();
        encoder.finish().unwrap()
    }

    #[test]
    fn crawls_unitypackage_paths_docs_and_pipelines() {
        let dir = tempfile::tempdir().unwrap();
        let lib_root = dir.path().join("MyAssets");
        let pkg = lib_root.join("Nature/NaturePack.unitypackage");
        fs::create_dir_all(pkg.parent().unwrap()).unwrap();

        let pkg_json = br#"{"name":"com.demo.nature","displayName":"Nature Environment","version":"1.2.0","dependencies":{"com.unity.render-pipelines.universal":"14.0.0"}}"#;
        let readme = b"# Nature Environment\nIncludes stylized pine trees and URP foliage shaders.";
        let bytes = build_unitypackage(&[
            ("aaaa1111bbbb2222cccc3333dddd4444", "Assets/Nature/Prefabs/PineTree.prefab\naaaa1111bbbb2222cccc3333dddd4444", b"prefab"),
            ("bbbb1111bbbb2222cccc3333dddd4444", "Assets/Nature/Models/PineTree.fbx", b"fbx"),
            ("cccc1111bbbb2222cccc3333dddd4444", "Assets/Nature/Shaders/Foliage.shadergraph", b"shader"),
            ("dddd1111bbbb2222cccc3333dddd4444", "Assets/Nature/package.json", pkg_json),
            ("eeee1111bbbb2222cccc3333dddd4444", "Assets/Nature/README.md", readme),
        ]);
        fs::write(&pkg, bytes).unwrap();

        let entry = crawl_unitypackage(&lib_root, &pkg);
        assert!(entry.valid);
        assert_eq!(entry.rel_path, "Nature/NaturePack.unitypackage");
        assert_eq!(entry.summary.entry_count, 5);
        assert!(entry.summary.contained_kinds.contains(&"prefab".to_string()));
        assert!(entry.summary.contained_kinds.contains(&"mesh".to_string()));
        assert!(entry.summary.contained_kinds.contains(&"shader".to_string()));
        assert_eq!(entry.summary.render_pipelines, vec!["URP"]);
        assert_eq!(
            entry.summary.unity_info.as_ref().unwrap().display_name,
            "Nature Environment"
        );
        assert!(entry.summary.readme_excerpt.contains("stylized pine trees"));
        assert!(entry
            .internal_paths
            .contains(&"Assets/Nature/Prefabs/PineTree.prefab".to_string()));
    }

    #[test]
    fn saves_and_loads_cache_inside_library_root() {
        let dir = tempfile::tempdir().unwrap();
        let lib_root = dir.path().join("ExternalDriveLib");
        fs::create_dir_all(&lib_root).unwrap();

        let mut cache = PackageCacheFile::default();
        cache.entries.insert(
            "Pack/a.unitypackage".to_string(),
            PackageCacheEntry {
                rel_path: "Pack/a.unitypackage".to_string(),
                size_bytes: 42,
                modified_ms: 99,
                valid: true,
                crawled_at: "2026-01-01T00:00:00.000Z".to_string(),
                tags_seeded: true,
                summary: PackageSummary::default(),
                internal_paths: vec!["Assets/Foo/Bar.prefab".to_string()],
            },
        );
        assert!(save_library_cache(&lib_root, &cache));
        assert!(lib_root.join(".polyvault/package-cache.json").is_file());

        let loaded = load_library_cache(&lib_root);
        assert_eq!(loaded.entries.len(), 1);
        assert_eq!(
            loaded.entries["Pack/a.unitypackage"].internal_paths,
            vec!["Assets/Foo/Bar.prefab"]
        );
    }

    #[test]
    fn rejects_non_tar_stub_cleanly() {
        let dir = tempfile::tempdir().unwrap();
        let lib_root = dir.path().join("Lib");
        let pkg = lib_root.join("Pack/sheet.unitypackage");
        fs::create_dir_all(pkg.parent().unwrap()).unwrap();
        fs::write(&pkg, b"fake-pkg").unwrap();

        let entry = crawl_unitypackage(&lib_root, &pkg);
        assert!(!entry.valid);
        assert!(entry.internal_paths.is_empty());
    }
}
