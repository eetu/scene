fn main() -> anyhow::Result<()> {
    scene_backend::shutdown::run(party_backend::run_server())
}
