fn main() -> anyhow::Result<()> {
    scene_backend::shutdown::run(tracker_backend::run_server())
}
