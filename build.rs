fn main() {
    // rust-embed needs the folder to exist even if the dashboard was not built yet.
    let dist = std::path::Path::new("web/dist");
    if !dist.exists() {
        let _ = std::fs::create_dir_all(dist);
    }
    println!("cargo:rerun-if-changed=web/dist");
    println!("cargo:rerun-if-changed=tracker/script.js");
}
