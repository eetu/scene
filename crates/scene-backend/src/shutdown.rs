//! Clean exit on SIGTERM/SIGINT. In the deployed containers the binary is PID 1,
//! and the kernel drops any signal PID 1 has no handler for — so without this,
//! `podman stop` waits out its timeout and SIGKILLs.

use std::future::{Future, IntoFuture};
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use tokio::net::TcpListener;
use tokio::signal::unix::{signal, SignalKind};
use tokio::sync::Notify;

/// How long in-flight requests (a video stream, a transcode) get to finish
/// after the signal. Inside podman's 10 s stop timeout.
const DRAIN: Duration = Duration::from_secs(5);

/// How long background blocking work (a scan mid-walk) gets once the server
/// has stopped. Not waited out: an interrupted scan's transaction rolls back
/// and the next scan redoes it.
const BLOCKING_GRACE: Duration = Duration::from_secs(1);

/// Run `server` to completion on a multi-thread runtime, then shut the runtime
/// down without waiting on blocking tasks — dropping it would block until a
/// running scan finished. Use instead of `#[tokio::main]`.
pub fn run(server: impl Future<Output = anyhow::Result<()>>) -> anyhow::Result<()> {
    let rt = tokio::runtime::Runtime::new()?;
    let result = rt.block_on(server);
    rt.shutdown_timeout(BLOCKING_GRACE);
    result
}

/// Serve `app` until SIGTERM or SIGINT, then stop accepting and let in-flight
/// requests finish for up to [`DRAIN`].
pub async fn serve(listener: TcpListener, app: Router) -> std::io::Result<()> {
    let mut term = signal(SignalKind::terminate())?;
    let mut int = signal(SignalKind::interrupt())?;
    let stopping = Arc::new(Notify::new());
    let notify = stopping.clone();
    let server = axum::serve(listener, app).with_graceful_shutdown(async move {
        let name = tokio::select! {
            _ = term.recv() => "SIGTERM",
            _ = int.recv() => "SIGINT",
        };
        tracing::info!(signal = name, "shutting down");
        notify.notify_one();
    });
    tokio::select! {
        result = server.into_future() => result,
        () = async { stopping.notified().await; tokio::time::sleep(DRAIN).await } => {
            tracing::warn!(drain = ?DRAIN, "requests still in flight; exiting anyway");
            Ok(())
        }
    }
}
