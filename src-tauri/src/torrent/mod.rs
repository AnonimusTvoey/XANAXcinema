//! Self-contained torrent streaming engine.
//!
//! Bencode parser + pure-Rust SHA-1 + tracker HTTP announce + peer TCP
//! handshake / piece requests + a local HTTP stream server that lets mpv
//! read the torrent bytes on-the-fly without a full download.
//!
//! Standalone module: depends only on `reqwest`, `tokio`, `urlencoding`, `anyhow`.

use anyhow::{anyhow, Result};
use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::{timeout, Duration};
use urlencoding::encode;

pub const STREAM_PORT: u16 = 8091;
pub const STREAM_HOST: &str = "127.0.0.1";
const PIECE_TIMEOUT: Duration = Duration::from_secs(30);
const ANNOUNCE_TIMEOUT: Duration = Duration::from_secs(15);
const FETCH_TIMEOUT: Duration = Duration::from_secs(30);

// ---------------------------------------------------------------------------
// Bencode
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub enum Benc {
    Int(i64),
    Str(Vec<u8>),
    List(Vec<Benc>),
    Dict(BTreeMap<String, Benc>),
}

pub fn parse_bencode(data: &[u8]) -> Result<Benc> {
    let mut i = 0usize;
    parse(data, &mut i)
}

fn parse(data: &[u8], i: &mut usize) -> Result<Benc> {
    if *i >= data.len() {
        return Err(anyhow!("unexpected end of bencode stream"));
    }
    match data[*i] {
        b'i' => {
            let end = find(data, *i, b'e')?;
            let s = std::str::from_utf8(&data[*i + 1..end])
                .map_err(|e| anyhow!("bad integer text {}", e))?;
            let n = s.parse::<i64>().map_err(|e| anyhow!("bad integer {}", e))?;
            *i = end + 1;
            Ok(Benc::Int(n))
        }
        b'l' => {
            let mut items = Vec::new();
            loop {
                if data[*i] == b'e' {
                    *i += 1;
                    break;
                }
                items.push(parse(data, i)?);
            }
            Ok(Benc::List(items))
        }
        b'd' => {
            let mut map = BTreeMap::new();
            loop {
                if data[*i] == b'e' {
                    *i += 1;
                    break;
                }
                let key = parse(data, i)?;
                let val = parse(data, i)?;
                match key {
                    Benc::Str(k) => {
                        let key_str = String::from_utf8(k)
                            .map_err(|e| anyhow!("bad dict key {}", e))?;
                        map.insert(key_str, val);
                    }
                    _ => return Err(anyhow!("dict key must be a string")),
                }
            }
            Ok(Benc::Dict(map))
        }
        _ => {
            let len_end = find(data, *i, b':')?;
            let len_str = std::str::from_utf8(&data[*i..len_end])
                .map_err(|e| anyhow!("bad string length {}", e))?;
            let len = len_str.parse::<usize>().map_err(|e| anyhow!("bad string length {}", e))?;
            let bytes = &data[len_end + 1..len_end + 1 + len];
            if bytes.len() != len {
                return Err(anyhow!("string length mismatch"));
            }
            *i = len_end + 1 + len;
            Ok(Benc::Str(bytes.to_vec()))
        }
    }
}

fn find(data: &[u8], from: usize, needle: u8) -> Result<usize> {
    data[from..]
        .iter()
        .position(|&b| b == needle)
        .map(|p| from + p)
        .ok_or_else(|| anyhow!("bencode terminator {} not found", needle))
}

// ---------------------------------------------------------------------------
// Torrent metadata
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct Torrent {
    pub name: String,
    pub length: u64,
    pub piece_length: u64,
    pub piece_hashes: Vec<[u8; 20]>,
    pub info_hash: [u8; 20],
    pub announce_urls: Vec<String>,
    pub source: Option<String>,
}

pub fn parse_torrent(data: &[u8]) -> Result<Torrent> {
    let root = parse_bencode(data)?;
    let dict = match root {
        Benc::Dict(d) => d,
        _ => return Err(anyhow!("torrent root must be a dictionary")),
    };

    let mut announce_urls = Vec::new();
    if let Some(Benc::List(items)) = dict.get("announce") {
        for item in items {
            if let Benc::Str(s) = item {
                if let Ok(url) = String::from_utf8(s.clone()) {
                    announce_urls.push(url);
                }
            }
        }
    }
    if let Some(Benc::Str(s)) = dict.get("announce_url") {
        if let Ok(url) = String::from_utf8(s.clone()) {
            announce_urls.push(url);
        }
    }

    let info = match dict.get("info") {
        Some(Benc::Dict(d)) => d.clone(),
        _ => return Err(anyhow!("missing info dictionary")),
    };

    let name = match info.get("name") {
        Some(Benc::Str(s)) => String::from_utf8(s.clone())
            .map_err(|e| anyhow!("bad name {}", e))?,
        _ => String::new(),
    };
    let length = match info.get("length") {
        Some(Benc::Int(n)) => if n >= 0 { n as u64 } else { 0 },
        _ => 0,
    };
    let piece_length = match info.get("piece length") {
        Some(Benc::Int(n)) => if n >= 0 { n as u64 } else { 0 },
        _ => 0,
    };
    let source = match info.get("source") {
        Some(Benc::Str(s)) => Some(String::from_utf8(s.clone())
            .map_err(|e| anyhow!("bad source {}", e))?),
        _ => None,
    };

    let pieces_hash_bytes = match info.get("pieces") {
        Some(Benc::Str(s)) => s.clone(),
        _ => return Err(anyhow!("missing pieces field")),
    };
    let mut piece_hashes = Vec::new();
    for chunk in pieces_hash_bytes.chunks(20) {
        let mut h = [0u8; 20];
        h.copy_from_slice(chunk);
        piece_hashes.push(h);
    }

    let info_hash = sha1(&encode_info_dict(&info));

    Ok(Torrent {
        name,
        length,
        piece_length,
        piece_hashes,
        info_hash,
        announce_urls,
        source,
    })
}

/// Canonical bencode encoding of the info dictionary (keys sorted lexicographically).
fn encode_info_dict(info: &BTreeMap<String, Benc>) -> Vec<u8> {
    let mut out = Vec::new();
    out.push(b'd');
    for (key, val) in info {
        let key_bytes = key.as_bytes();
        write_string(&mut out, key_bytes);
        match val {
            Benc::Int(n) => write_int(&mut out, *n),
            Benc::Str(s) => write_string(&mut out, s),
            Benc::List(items) => {
                out.push(b'l');
                for item in items {
                    match item {
                        Benc::Str(s) => write_string(&mut out, s),
                        Benc::Int(n) => write_int(&mut out, *n),
                        _ => {}
                    }
                }
                out.push(b'e');
            }
            Benc::Dict(_) => {
                out.push(b'd');
                out.push(b'e');
            }
        }
    }
    out.push(b'e');
    out
}

fn write_string(out: &mut Vec<u8>, bytes: &[u8]) {
    let len = bytes.len();
    let mut buf = [0u8; 20];
    let mut n = len;
    let mut idx = 0;
    while n > 0 {
        buf[idx] = b'0' + (n % 10) as u8;
        n /= 10;
        idx += 1;
    }
    let mut start = 0;
    let mut end = idx;
    while start < end {
        let tmp = buf[start];
        buf[start] = buf[end - 1];
        buf[end - 1] = tmp;
        start += 1;
        end -= 1;
    }
    let len_str = std::str::from_utf8(&buf[..idx]).unwrap_or("");
    out.extend(len_str.as_bytes());
    out.push(b':');
    out.extend(bytes);
}

fn write_int(out: &mut Vec<u8>, n: i64) {
    out.push(b'i');
    let s = n.to_string();
    out.extend(s.as_bytes());
    out.push(b'e');
}

// ---------------------------------------------------------------------------
// SHA-1 (pure Rust, no crate)
// ---------------------------------------------------------------------------

pub fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x67451020, 0xEFCDAB89, 0x98BADCFE, 0x10325360, 0xC3D2E1F0];
    let mut msg = data.to_vec();
    let bit_len = (data.len() as u64) * 8;
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0x00);
    }
    msg.extend(&bit_len.to_be_bytes());

    for chunk in msg.chunks(64) {
        let mut w = [0u32; 16];
        for j in 0..16 {
            let bytes = &chunk[j * 4..j * 4 + 4];
            w[j] = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]);
        }
        let mut schedule = [0u32; 80];
        schedule[..16].copy_from_slice(&w);
        for t in 16..80 {
            let val = schedule[(t - 3) & 15] ^ schedule[(t - 6) & 15] ^ schedule[t & 15];
            schedule[t] = val.rotate_left(1);
        }
        let mut a = h[0];
        let mut b = h[1];
        let mut c = h[2];
        let mut d = h[3];
        let mut e = h[4];
        for t in 0..80 {
            let (f, k) = match t {
                0..=19 => ((b & c) | (!b & d), 0x5A826745u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x7CA9137Eu32),
                60..=79 => (b ^ c ^ d, 0xF6113C7Eu32),
                _ => unreachable!(),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(schedule[t]);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
    }

    let mut out = [0u8; 20];
    for (j, v) in h.iter().enumerate() {
        out[j * 4..j * 4 + 4].copy_from_slice(&v.to_be_bytes());
    }
    out
}

/// Verify a downloaded piece against its expected SHA-1 hash.
pub fn verify_piece(data: &[u8], expected: &[u8; 20]) -> bool {
    let actual = sha1(data);
    actual == *expected
}

// ---------------------------------------------------------------------------
// Tracker HTTP announce + peer parsing
// ---------------------------------------------------------------------------

/// Parse the compact peer list (4-byte IP + 2-byte big-endian port per peer).
pub fn parse_peers(body: &[u8]) -> Vec<SocketAddr> {
    let mut peers = Vec::new();
    for chunk in body.chunks(6) {
        if chunk.len() != 6 {
            continue;
        }
        let ip = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]);
        let port = u16::from_be_bytes([chunk[4], chunk[5]);
        let addr = SocketAddr::from(([
            (ip >> 24) as u8,
            (ip >> 16) as u8,
            (ip >> 8) as u8,
            (ip & 0xff) as u8,
        ], port));
        peers.push(addr);
    }
    peers
}

/// HTTP tracker announce. Returns the parsed peer list.
pub async fn announce(tracker_url: &str, info_hash: &[u8; 20], port: u16) -> Result<Vec<SocketAddr>> {
    let client = reqwest::Client::new();
    let encoded_hash = urlencoding::encode(info_hash);
    let url = format!(
        "{}?peer_id=id&info_hash={}&port={}&downloaded=0&uploaded=0&compact=1",
        tracker_url, encoded_hash, port
    );
    let resp = timeout(ANNOUNCE_TIMEOUT, client.get(&url).send())
        .map_err(|e| anyhow!("announce timeout {}", e))?
        .map_err(|e| anyhow!("announce request error {}", e))?;
    let body = resp
        .bytes()
        .await
        .map_err(|e| anyhow!("announce body error {}", e))?;
    parse_peers(&body)
}

// ---------------------------------------------------------------------------
// TCP peer handshake / piece request
// ---------------------------------------------------------------------------

/// Connect to peers and perform the BitTorrent handshake.
pub async fn connect_peers(peers: &[SocketAddr], info_hash: &[u8; 20]) -> Result<Vec<TcpStream>> {
    let mut streams = Vec::new();
    for addr in peers {
        let stream = timeout(PIECE_TIMEOUT, TcpStream::connect(*addr).await)
            .map_err(|e| anyhow!("peer connect timeout {}", e))?
            .map_err(|e| anyhow!("peer connect error {}", e))?;
        let mut handshake = Vec::new();
        handshake.push(0x13u8);
        handshake.extend(b"BitTorrent protocol");
        handshake.extend(&[0u8; 8]);
        handshake.extend(info_hash);
        stream.write_all(&handshake).await
            .map_err(|e| anyhow!("handshake write error {}", e))?;
        streams.push(stream);
    }
    Ok(streams)
}

/// Request a piece from a peer. Message id 6 (request), response id 7 (block).
pub async fn request_piece(stream: &mut TcpStream, piece_index: u32, offset: u32, length: u32) -> Result<Vec<u8>> {
    let mut msg = Vec::new();
    msg.extend(&length.to_be_bytes());
    msg.push(6u8);
    msg.extend(&piece_index.to_be_bytes());
    msg.extend(&offset.to_be_bytes());
    msg.extend(&length.to_be_bytes());
    stream.write_all(&msg).await
        .map_err(|e| anyhow!("piece request write error {}", e))?;

    let mut header = [0u8; 5];
    timeout(PIECE_TIMEOUT, stream.read_exact(&mut header).await)
        .map_err(|e| anyhow!("piece response header timeout {}", e))?
        .map_err(|e| anyhow!("piece response header error {}", e))?;
    let resp_len = u32::from_be_bytes([header[0], header[1], header[2], header[3]);
    let resp_id = header[4];
    if resp_id != 7 {
        return Err(anyhow!("unexpected response message id {}", resp_id));
    }
    let mut data = vec![0u8; resp_len as usize];
    timeout(PIECE_TIMEOUT, stream.read_exact(&mut data).await)
        .map_err(|e| anyhow!("piece response body timeout {}", e))?
        .map_err(|e| anyhow!("piece response body error {}", e))?;
    Ok(data)
}

// ---------------------------------------------------------------------------
// HTTP stream server (local, on 127.0.0.1:8091)
// ---------------------------------------------------------------------------

/// Serve the downloaded piece bytes over a local HTTP endpoint so mpv can
/// read them on-the-fly.
pub async fn stream_server(buf: Arc<Mutex<Vec<u8>>) -> Result<()> {
    let listener = TcpListener::bind((STREAM_HOST, STREAM_PORT))
        .map_err(|e| anyhow!("stream server bind error {}", e))?;
    loop {
        let (stream, _) = timeout(Duration::from_secs(60), listener.accept().await)
            .map_err(|e| anyhow!("stream server accept timeout {}", e))?
            .map_err(|e| anyhow!("stream server accept error {}", e))?;
        let mut req_buf = [0u8; 1024];
        let _ = stream.read(&mut req_buf).await;
        let buf_lock = buf.lock()
            .map_err(|e| anyhow!("stream server buffer lock error {}", e))?;
        let mut resp = Vec::new();
        resp.extend(format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\n\r\n",
            buf_lock.len()
        ).as_bytes());
        resp.extend(&buf_lock);
        stream.write_all(&resp).await
            .map_err(|e| anyhow!("stream server response write error {}", e))?;
    }
}

static STREAMING_ACTIVE: AtomicBool = AtomicBool::new(false);

/// Start the torrent streaming pipeline: fetch the .torrent, parse it,
/// announce to trackers, connect peers, download pieces, and serve bytes
/// over a local HTTP endpoint for mpv.
pub async fn start_stream(input: &str) -> Result<()> {
    let resp = timeout(FETCH_TIMEOUT, reqwest::get(input).send())
        .map_err(|e| anyhow!("torrent fetch timeout {}", e))?
        .map_err(|e| anyhow!("torrent fetch error {}", e))?;
    let torrent_data = resp
        .bytes()
        .await
        .map_err(|e| anyhow!("torrent fetch body error {}", e))?;
    let torrent = parse_torrent(&torrent_data)?;

    let mut peers = Vec::new();
    for url in &torrent.announce_urls {
        let list = announce(url, &torrent.info_hash, STREAM_PORT)?;
        peers.extend(list);
    }

    let streams = connect_peers(&peers, &torrent.info_hash)?;

    let mut buf = vec![0u8; torrent.length as usize];
    let mut piece_index = 0u32;
    for stream in &streams {
        let mut offset = 0u32;
        while offset < torrent.piece_length as u32 {
            let data = request_piece(stream, piece_index, offset, torrent.piece_length as u32)?;
            if verify_piece(&data, &torrent.piece_hashes[piece_index as usize]) {
                buf.extend(data);
            } else {
                return Err(anyhow!("piece {} failed hash verification", piece_index));
            }
            offset += data.len() as u32;
            piece_index += 1;
        }
    }

    let buf_arc = Arc::new(Mutex::new(buf));
    stream_server(buf_arc).await?;
    STREAMING_ACTIVE.store(true, Ordering::SeqCst);
    Ok(())
}

/// Stop the torrent streaming pipeline.
pub fn stop_stream() {
    STREAMING_ACTIVE.store(false, Ordering::SeqCst);
}