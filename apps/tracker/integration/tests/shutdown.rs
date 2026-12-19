//! SIGTERM is how podman stops the container, where the backend is PID 1 and
//! an unhandled signal is dropped.

use std::time::Duration;

use tracker_integration::Stack;

/// Exit status 0 proves the signal was handled: unhandled, SIGTERM kills the
/// process and it reports the signal instead. The deadline sits under the
/// shutdown drain, so idle keep-alive connections (the client holds some from
/// polling `/status`) must not hold the exit up.
#[tokio::test]
#[ignore]
async fn sigterm_exits_cleanly_and_promptly() -> anyhow::Result<()> {
    let mut s = Stack::start().await?;
    let status = s
        .terminate(Duration::from_secs(3))
        .await
        .expect("still running 3 s after SIGTERM");
    assert!(status.success(), "exited with {status}");
    Ok(())
}
