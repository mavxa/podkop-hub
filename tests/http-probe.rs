// Loopback-only test endpoint. Never forwards traffic.
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    time::Duration,
};
fn main() -> std::io::Result<()> {
    for client in TcpListener::bind("127.0.0.1:19883")?.incoming() {
        let mut c = client?;
        c.set_read_timeout(Some(Duration::from_secs(3)))?;
        let mut reader = BufReader::new(c.try_clone()?);
        for step in 0..2 {
            let mut request = String::new();
            if reader.read_line(&mut request).is_err() {
                break;
            }
            let mut line = String::new();
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap_or_default() == 0 || line == "\r\n" {
                    break;
                }
            }
            if step == 0 && request.starts_with("CONNECT ") {
                c.write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")?;
            } else if request.starts_with("HEAD ") {
                c.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")?;
                break;
            } else {
                c.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\nhub-ok",
                )?;
                break;
            }
        }
    }
    Ok(())
}
