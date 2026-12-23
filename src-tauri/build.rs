use std::{fs, path::Path};

fn assets(root: &Path, dir: &Path, code: &mut String) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            assets(root, &path, code);
            continue;
        }
        let name = path
            .strip_prefix(root)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        if name == "custom.css"
            || !matches!(
                path.extension().and_then(|e| e.to_str()),
                Some("js" | "css" | "html" | "jpg")
            )
        {
            continue;
        }
        code.push_str(&format!(
            "{name:?} => include_bytes!({:?}),\n",
            path.canonicalize().unwrap()
        ));
    }
}
fn main() {
    tauri_build::build();
    println!("cargo:rerun-if-changed=../ui");
    let root = Path::new("../ui");
    let mut code = String::from("match rel {\n");
    assets(root, root, &mut code);
    code.push_str("_ => return None,\n}");
    fs::write(
        Path::new(&std::env::var("OUT_DIR").unwrap()).join("assets.rs"),
        code,
    )
    .unwrap();
}
