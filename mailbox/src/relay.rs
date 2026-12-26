//! Forwards a small set of BNB Chain calls. The node sees this server, and this
//! server sees a Nym address, so neither learns the caller's IP.
use anyhow::{bail, ensure, Result};
use serde_json::{json, Value};
use std::time::Duration;

const ALLOWED: &[&str] = &[
    "eth_blockNumber",
    "eth_call",
    "eth_chainId",
    "eth_estimateGas",
    "eth_gasPrice",
    "eth_getBalance",
    "eth_getCode",
    "eth_getStorageAt",
    "eth_getTransactionByHash",
    "eth_getTransactionCount",
    "eth_getTransactionReceipt",
    "eth_sendRawTransaction",
];
const MAX_CALLS: usize = 8;
const MAX_REPLY: usize = 48 * 1024;

#[derive(Clone)]
pub struct Relay {
    http: reqwest::Client,
    nodes: Vec<String>,
}

pub fn check(calls: &[Value]) -> Result<()> {
    ensure!(!calls.is_empty() && calls.len() <= MAX_CALLS, "bad number of calls");
    for c in calls {
        ensure!(c["method"].as_str().is_some_and(|m| ALLOWED.contains(&m)), "that call is not allowed");
        ensure!(c["params"].is_array(), "bad params");
    }
    Ok(())
}

impl Relay {
    pub fn new(nodes: Vec<String>) -> Result<Self> {
        let http = reqwest::Client::builder().timeout(Duration::from_secs(5)).build()?;
        Ok(Self { http, nodes })
    }

    /// The address BNB Chain nodes see for every relayed call.
    pub async fn exit_ip(&self) -> Result<String> {
        let ip = self.http.get("https://api.ipify.org").send().await?.error_for_status()?.text().await?;
        Ok(ip.trim().parse::<std::net::IpAddr>()?.to_string())
    }

    /// Answers in the order the calls were made, trying each node until one responds.
    pub async fn run(&self, calls: Vec<Value>) -> Result<Vec<Value>> {
        check(&calls)?;
        let batch: Vec<Value> = calls
            .iter()
            .enumerate()
            .map(|(id, c)| json!({"jsonrpc": "2.0", "id": id, "method": c["method"], "params": c["params"]}))
            .collect();
        for node in &self.nodes {
            let Ok(mut res) = self.http.post(node).json(&batch).send().await else { continue };
            let mut body = Vec::new();
            while let Ok(Some(part)) = res.chunk().await {
                ensure!(body.len() + part.len() <= MAX_REPLY, "the answer is too large");
                body.extend_from_slice(&part);
            }
            let Ok(Value::Array(mut out)) = serde_json::from_slice(&body) else { continue };
            if out.len() != calls.len() {
                continue;
            }
            out.sort_by_key(|r| r["id"].as_u64());
            return Ok(out
                .into_iter()
                .map(|r| match r.get("error") {
                    Some(e) => json!({ "error": e }),
                    None => json!({ "result": r["result"] }),
                })
                .collect());
        }
        bail!("BNB Chain did not answer")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_calls_pass() {
        let call = |m: &str| json!({"method": m, "params": []});
        assert!(check(&[call("eth_call"), call("eth_sendRawTransaction")]).is_ok());
        assert!(check(&[call("eth_call"), call("debug_traceTransaction")]).is_err());
        assert!(check(&[]).is_err());
        assert!(check(&vec![call("eth_call"); 9]).is_err());
        assert!(check(&[json!({"method": "eth_call"})]).is_err());
    }
}
