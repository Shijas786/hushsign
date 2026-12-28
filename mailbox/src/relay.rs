//! Forwards a small set of BNB Chain calls. The node sees this server, and this
//! server sees a Nym address, so neither learns the caller's IP.
use crate::store::Store;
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
    "eth_getBlockByNumber",
    "eth_getCode",
    "eth_getStorageAt",
    "eth_getTransactionByHash",
    "eth_getTransactionCount",
    "eth_getTransactionReceipt",
    "eth_sendRawTransaction",
    "pm_isSponsorable",
    "pm_sendRawTransaction",
];
const MAX_CALLS: usize = 8;
const MAX_REPLY: usize = 48 * 1024;
/// The receipt of a five-person private payroll is about 60 KB, and it cannot be split.
const MAX_SINGLE_REPLY: usize = 128 * 1024;

fn max_reply(calls: usize) -> usize {
    if calls == 1 {
        MAX_SINGLE_REPLY
    } else {
        MAX_REPLY
    }
}

#[derive(serde::Deserialize)]
struct PoolRelay {
    contract: String,
    // The relay pays msg.sender. USDT rejects the default zero sender in eth_call.
    sender: String,
}

#[derive(Clone)]
pub struct Relay {
    http: reqwest::Client,
    nodes: Vec<String>,
    fuel: Option<Fuel>,
}

/// MegaFuel pays the gas for calls our policy allows. The key stays on this server.
#[derive(Clone)]
pub struct Fuel {
    pub url: String,
    pub policy: String,
}

pub fn check(calls: &[Value]) -> Result<()> {
    ensure!(
        !calls.is_empty() && calls.len() <= MAX_CALLS,
        "bad number of calls"
    );
    for c in calls {
        ensure!(
            c["method"].as_str().is_some_and(|m| ALLOWED.contains(&m)),
            "that call is not allowed"
        );
        ensure!(c["params"].is_array(), "bad params");
        if c["method"] == "eth_getBlockByNumber" {
            ensure!(
                c["params"] == json!(["finalized", false]),
                "only finalized headers are allowed"
            );
        }
    }
    Ok(())
}

impl Relay {
    /// Verify the proof against the live pool before consuming a queue slot.
    pub async fn withdrawal(
        &self,
        database: &str,
        id: &str,
        data: &str,
    ) -> Result<(String, Option<String>)> {
        Store::check_withdrawal(data)?;
        let pool: PoolRelay = serde_json::from_str(include_str!("../../web/src/core/relay.json"))?;
        let results = self.ask_nodes(&[
            json!({"method":"eth_getCode","params":[pool.contract,"latest"]}),
            json!({"method":"eth_call","params":[{"from":pool.sender,"to":pool.contract,"data":data,"gas":"0x1e8480"},"latest"]}),
        ]).await?;
        ensure!(
            results[0]["result"]
                .as_str()
                .is_some_and(|code| code.len() > 2),
            "The pool is unavailable."
        );
        ensure!(
            results[1]["result"] == "0x",
            "The pool could not verify the withdrawal. Refresh and try again."
        );
        Store::open(database)?.relay(id, data)
    }

    pub fn new(nodes: Vec<String>, fuel: Option<Fuel>) -> Result<Self> {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()?;
        Ok(Self { http, nodes, fuel })
    }

    /// Use the same IP echo as the browser. Never forward the caller's headers or data.
    pub const ECHO: &'static str = "https://hushsign.vercel.app/api/ip";

    pub async fn exit_ip(&self) -> Result<String> {
        let response = self.http.get(Self::ECHO).send().await?.error_for_status()?;
        ensure!(response.url().as_str() == Self::ECHO, "IP check redirected");
        let response = response.json::<Value>().await?;
        let ip = response["ip"].as_str().unwrap_or_default();
        Ok(ip.parse::<std::net::IpAddr>()?.to_string())
    }

    async fn sponsor(&self, call: &Value) -> Value {
        let failed = || json!({ "error": { "code": -32000, "message": "Free gas is not available right now." } });
        let Some(fuel) = &self.fuel else {
            return failed();
        };
        let method = match call["method"].as_str() {
            Some("pm_sendRawTransaction") => "eth_sendRawTransaction",
            _ => "pm_isSponsorable",
        };
        let ask = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": call["params"]});
        let sent = self
            .http
            .post(&fuel.url)
            .header("X-MegaFuel-Policy-Uuid", &fuel.policy)
            .json(&ask)
            .send()
            .await;
        let Ok(res) = sent else { return failed() };
        let Ok(r) = res.json::<Value>().await else {
            return failed();
        };
        match (r.get("error"), r.get("result")) {
            (Some(e), _) => json!({ "error": e }),
            (_, Some(v)) => json!({ "result": v }),
            _ => failed(),
        }
    }

    /// Answers in the order the calls were made.
    pub async fn run(&self, calls: Vec<Value>) -> Result<Vec<Value>> {
        check(&calls)?;
        let sponsored = |c: &Value| c["method"].as_str().is_some_and(|m| m.starts_with("pm_"));
        let plain: Vec<Value> = calls.iter().filter(|c| !sponsored(c)).cloned().collect();
        let mut answers = if plain.is_empty() {
            vec![]
        } else {
            self.ask_nodes(&plain).await?
        }
        .into_iter();
        let mut out = Vec::new();
        for c in &calls {
            out.push(if sponsored(c) {
                self.sponsor(c).await
            } else {
                answers.next().unwrap_or_default()
            });
        }
        Ok(out)
    }

    /// Tries each node until one responds.
    async fn ask_nodes(&self, calls: &[Value]) -> Result<Vec<Value>> {
        let batch: Vec<Value> = calls
            .iter()
            .enumerate()
            .map(|(id, c)| json!({"jsonrpc": "2.0", "id": id, "method": c["method"], "params": c["params"]}))
            .collect();
        for node in &self.nodes {
            let Ok(mut res) = self.http.post(node).json(&batch).send().await else {
                continue;
            };
            let mut body = Vec::new();
            while let Ok(Some(part)) = res.chunk().await {
                ensure!(
                    body.len() + part.len() <= max_reply(calls.len()),
                    "the answer is too large"
                );
                body.extend_from_slice(&part);
            }
            let Ok(Value::Array(mut out)) = serde_json::from_slice(&body) else {
                continue;
            };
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
    fn one_long_receipt_fits_but_batches_stay_small() {
        assert!(max_reply(1) > 100 * 1024);
        assert_eq!(max_reply(2), MAX_REPLY);
    }

    #[test]
    fn only_listed_calls_pass() {
        let call = |m: &str| json!({"method": m, "params": []});
        assert!(check(&[call("eth_call"), call("eth_sendRawTransaction")]).is_ok());
        assert!(check(&[call("eth_call"), call("debug_traceTransaction")]).is_err());
        assert!(check(&[]).is_err());
        assert!(check(&vec![call("eth_call"); 9]).is_err());
        assert!(check(&[json!({"method": "eth_call"})]).is_err());
        let block = |full| json!({"method": "eth_getBlockByNumber", "params": ["finalized", full]});
        assert!(check(&[block(false)]).is_ok());
        assert!(check(&[block(true)]).is_err());
    }
}
