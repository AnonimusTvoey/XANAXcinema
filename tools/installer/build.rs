fn main() {
    #[cfg(windows)]
    {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("../../src-tauri/icons/icon.ico");
        res.compile().expect("failed to embed installer icon");
    }
    println!("cargo:rerun-if-changed=../../src-tauri/icons/icon.ico");
}
