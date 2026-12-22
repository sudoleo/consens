//! Windows takes the symbol, the version and the manifest from a file that scripts/build_desktop.mjs has prepared.
fn main() {
    println!("cargo:rerun-if-env-changed=CONSENS_RESOURCE");
    if let Ok(resource) = std::env::var("CONSENS_RESOURCE") {
        println!("cargo:rerun-if-changed={resource}");
        println!("cargo:rustc-link-arg-bins={resource}");
        println!("cargo:rustc-link-arg-bins=/MANIFEST:NO");
    }
}
