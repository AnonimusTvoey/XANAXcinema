use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::Client;
use serde::Deserialize;

use crate::state::setting_of;

pub const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML like Gecko) Chrome/131.0.0.0 Safari/537.36 XANAXCinema/1.0";

#[derive(Deserialize)]
struct DohResponse {
    #[serde(default, rename = "Answer")]
    answer: Vec<DohRecord>,
}

#[derive(Deserialize)]
struct DohRecord {
    #[serde(rename = "type")]
    kind: u16,
    data: String,
}

/// DNS-over-HTTPS resolver (Cloudflare). Bootstrapped against 1.1.1.1 so it
/// keeps working when a provider DNS is poisoned or filtered.
struct DohResolver {
    client: Client,
}

impl Resolve for DohResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let client = self.client.clone();
        Box::pin(async move {
            let host = name.as_str().to_string();
            let url = format!(
                "https://cloudflare-dns.com/dns-query?name={}&type=A",
                urlencoding::encode(&host)
            );
            let response = client
                .get(url)
                .header("accept", "application/dns-json")
                .send()
                .await
                .map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?;
            let payload: DohResponse = response
                .json()
                .await
                .map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?;
            let addrs: Vec<SocketAddr> = payload
                .answer
                .into_iter()
                .filter(|record| record.kind == 1)
                .filter_map(|record| record.data.parse::<Ipv4Addr>().ok())
                .map(|ip| SocketAddr::from((ip, 0)))
                .collect();
            if addrs.is_empty() {
                return Err(format!("DoH: no A records for {host}").into());
            }
            Ok(Box::new(addrs.into_iter()) as Addrs)
        })
    }
}

pub fn build(settings: &HashMap<String, String>) -> Result<Client> {
    let mut builder = Client::builder()
        .user_agent(USER_AGENT)
        .cookie_store(true)
        .timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(10))
        .pool_idle_timeout(Duration::from_secs(90))
        .pool_max_idle_per_host(8)
        .redirect(reqwest::redirect::Policy::limited(10))
        .gzip(true)
        .brotli(true)
        .deflate(true);

    let proxy_url = setting_of(settings, "proxy_url");
    if !proxy_url.trim().is_empty() {
        let mut proxy = reqwest::Proxy::all(proxy_url.trim())
            .with_context(|| format!("Некорректный адрес прокси: {proxy_url}"))?;
        // Loopback services (TorrServer, built-in torrent engine) must
        // never go through the remote proxy — it would dial its own
        // localhost and fail every request.
        if let Some(no_proxy) = reqwest::NoProxy::from_string("127.0.0.1,localhost") {
            proxy = proxy.no_proxy(Some(no_proxy));
        }
        builder = builder.proxy(proxy);
    }

    let doh = setting_of(settings, "doh_enabled") != "false";
    if doh {
        let bootstrap = Client::builder()
            .user_agent(USER_AGENT)
            .https_only(true)
            .timeout(Duration::from_secs(8))
            .resolve(
                "cloudflare-dns.com",
                SocketAddr::from(([1, 1, 1, 1], 443)),
            )
            .build()
            .context("Не удалось инициализировать DoH bootstrap")?;
        builder = builder.dns_resolver(Arc::new(DohResolver { client: bootstrap }));
    }

    builder.build().context("Не удалось создать HTTP-клиент")
}

/// Headers that many video CDNs expect to see before returning a playlist.
pub fn player_headers(referer: &str) -> String {
    let clean = referer.replace([',', '\n', '\r'], " ");
    if clean.is_empty() {
        format!("User-Agent: {USER_AGENT}")
    } else {
        format!("User-Agent: {USER_AGENT},Referer: {clean},Origin: {}", origin_of(referer))
    }
}

pub fn origin_of(url: &str) -> String {
    if let Ok(parsed) = reqwest::Url::parse(url) {
        if let Some(host) = parsed.host_str() {
            let scheme = parsed.scheme();
            let port = parsed.port().map(|p| format!(":{p}")).unwrap_or_default();
            return format!("{scheme}://{host}{port}");
        }
    }
    String::new()
}
