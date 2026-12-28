mod relay;
mod store;
mod wire;

use anyhow::Result;
use nym_sdk::mixnet::{MixnetClientBuilder, MixnetMessageSender, Recipient, StoragePaths};
use relay::{Fuel, Relay};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{path::Path, str::FromStr, sync::Arc};
use store::Store;
use tokio::signal::unix::{signal, SignalKind};
use tokio::sync::Semaphore;

const NODES: &str =
    "https://bsc-testnet-rpc.publicnode.com,https://data-seed-prebsc-1-s1.bnbchain.org:8545";
const MAX_RELAYS: usize = 64;

#[derive(Deserialize)]
struct Envelope {
    req: String,
    from: String,
    #[serde(flatten)]
    request: Request,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Request {
    Put {
        room: String,
        id: String,
        data: String,
    },
    Get {
        room: String,
        after: i64,
    },
    Rpc {
        calls: Vec<Value>,
    },
    Exit,
    Invite {
        secret: String,
    },
    Pool {
        after: i64,
    },
    Relay {
        id: String,
        data: String,
    },
}

fn reply(req: &str, result: Result<Value>) -> Vec<u8> {
    let mut body = result.unwrap_or_else(|e| json!({ "error": e.to_string() }));
    body["req"] = json!(req);
    wire::frame(body.to_string().as_bytes())
}

fn parse(raw: &[u8]) -> Result<(Recipient, Envelope)> {
    let e: Envelope = serde_json::from_slice(wire::unframe(raw)?)?;
    Ok((Recipient::from_str(&e.from)?, e))
}

#[tokio::main]
async fn main() -> Result<()> {
    let dir = std::env::var("DATA_DIR").unwrap_or_else(|_| "data".into());
    std::fs::create_dir_all(&dir)?;
    let cosigner = std::env::var("COSIGNER_KEY").is_ok();
    let pool = std::env::var("POOL_KEY").is_ok();
    let database = format!("{dir}/mailbox.db");
    let store = Store::open(&database)?;
    let nodes = std::env::var("BSC_NODES").unwrap_or_else(|_| NODES.into());
    let fuel = match (
        std::env::var("MEGAFUEL_KEY"),
        std::env::var("MEGAFUEL_POLICY"),
    ) {
        (Ok(key), Ok(policy)) => Some(Fuel {
            url: format!("https://open-platform-ap.nodereal.io/{key}/megafuel-testnet/97"),
            policy,
        }),
        _ => None,
    };
    let relay = Relay::new(nodes.split(',').map(str::to_owned).collect(), fuel)?;
    let slots = Arc::new(Semaphore::new(MAX_RELAYS));

    let paths = StoragePaths::new_from_dir(Path::new(&dir).join("nym"))?;
    let mut client = MixnetClientBuilder::new_with_default_storage(paths)
        .await?
        .build()?
        .connect_to_mixnet()
        .await?;
    println!("mailbox address: {}", client.nym_address());

    let mut terminate = signal(SignalKind::terminate())?;
    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => break,
            _ = terminate.recv() => break,
            batch = client.wait_for_messages() => {
                // Exit when the mixnet connection is gone so the host restarts the process.
                let Some(batch) = batch else { anyhow::bail!("mixnet connection closed") };
                'messages: for m in batch {
                    let Ok((to, Envelope { req, request, .. })) = parse(&m.message) else {
                        eprintln!("ignored an unreadable message");
                        continue;
                    };
                    let sender = client.split_sender();
                    let result = match request {
                        Request::Put { room, id, data } => store.put(&room, &id, &data).map(|_| json!({})),
                        Request::Get { room, after } => store
                            .get(&room, after)
                            .map(|(items, more)| json!({ "items": items, "more": more })),
                        Request::Invite { .. } if !cosigner => Err(anyhow::anyhow!("Our signer is offline.")),
                        Request::Invite { secret } => store.invite(&secret).map(|_| json!({})),
                        Request::Pool { .. } | Request::Relay { .. } if !pool => {
                            Err(anyhow::anyhow!("Private payouts are offline."))
                        }
                        Request::Pool { after } => {
                            store.pool(after).map(|(items, more)| json!({ "items": items, "more": more }))
                        }
                        request => 'remote: {
                            if let Request::Relay { id, .. } = &request {
                                match store.relay_status(id) {
                                    Ok(None) => {}
                                    Ok(Some((state, tx))) => break 'remote Ok(json!({ "state": state, "tx": tx })),
                                    Err(e) => break 'remote Err(e),
                                }
                            }
                            let Ok(slot) = slots.clone().try_acquire_owned() else {
                                break 'remote Err(anyhow::anyhow!("busy, try again"));
                            };
                            let relay = relay.clone();
                            let database = database.clone();
                            tokio::spawn(async move {
                                let _slot = slot;
                                let result = match request {
                                    Request::Rpc { calls } => relay.run(calls).await.map(|r| json!({ "results": r })),
                                    Request::Relay { id, data } => relay.withdrawal(&database, &id, &data).await
                                        .map(|(state, tx)| json!({ "state": state, "tx": tx })),
                                    _ => relay.exit_ip().await.map(|ip| json!({ "ip": ip, "echo": Relay::ECHO })),
                                };
                                let _ = sender.send_message(to, reply(&req, result), Default::default()).await;
                            });
                            continue 'messages;
                        }
                    };
                    if sender.send_message(to, reply(&req, result), Default::default()).await.is_err() {
                        eprintln!("a reply could not be sent");
                    }
                }
            }
        }
    }
    client.disconnect().await;
    Ok(())
}
