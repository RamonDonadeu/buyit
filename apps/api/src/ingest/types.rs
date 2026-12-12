use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use serde_json::Value;

/// A product as every ingestor hands it to `save_products`, whatever the store.
#[derive(Debug, Clone, PartialEq)]
pub struct NormalizedProduct {
    pub external_id: String,
    pub name: String,
    pub packaging: Option<String>,
    pub thumbnail: Option<String>,
    pub url: Option<String>,
    /// Barcode: `Some(..)` when the store has an EAN field (its value may be missing), `None`
    /// when the store never exposes one (the stored EAN is then left untouched).
    pub ean: Option<Option<String>>,
    pub category_path: Vec<String>,
    pub price: Option<String>,
    /// Price before the current offer or price drop; `None` when the product is not discounted.
    pub regular_price: Option<String>,
    /// Price per reference unit (`reference_format`: kg, L or ud).
    pub reference_price: Option<String>,
    pub reference_format: Option<String>,
    pub unit_size: Option<String>,
    pub size_format: Option<String>,
    pub available: bool,
    pub raw: Value,
}

pub type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// One store's catalog, read in batches. Implementations must throttle their own requests.
pub trait StoreSource: Send {
    fn id(&self) -> &str;
    fn name(&self) -> &str;
    /// The next batch of products, `None` when the catalog is exhausted.
    fn next_batch(&mut self) -> BoxFut<'_, anyhow::Result<Option<Vec<NormalizedProduct>>>>;
    /// Current data for these products only (by external id), for refreshing what people use
    /// without downloading the whole catalog. Products the store no longer serves are left out.
    fn fetch_products<'a>(&'a mut self, external_ids: &'a [String]) -> BoxFut<'a, anyhow::Result<Vec<NormalizedProduct>>> {
        let _ = external_ids;
        let id = self.id().to_string();
        Box::pin(async move { anyhow::bail!("{id} cannot refresh single products") })
    }
}

/// GETs one JSON document per id, `delay` apart. A product failing alone is skipped (stores
/// answer 404, or even 500, for delisted products); every request failing means the store is down
/// or blocking us, so the whole fetch fails.
pub async fn fetch_each(
    http: &reqwest::Client,
    store: &str,
    ids: &[String],
    delay: Duration,
    url: impl Fn(&str) -> String,
) -> anyhow::Result<Vec<Value>> {
    let mut docs = Vec::with_capacity(ids.len());
    let mut last_error = None;
    for id in ids {
        tokio::time::sleep(delay).await;
        let outcome: anyhow::Result<Value> = async {
            let res = http.get(url(id)).send().await?.error_for_status()?;
            Ok(serde_json::from_slice(&res.bytes().await?)?)
        }
        .await;
        match outcome {
            Ok(doc) => docs.push(doc),
            Err(e) => {
                tracing::debug!(store, external_id = %id, err = %e, "product skipped in tracked refresh");
                last_error = Some(e);
            }
        }
    }
    match last_error {
        Some(e) if docs.is_empty() => Err(e.context(format!("{store}: every product request failed"))),
        _ => Ok(docs),
    }
}

/// Honest bot identification with a contact URL: Dia's firewall rejects agents without one.
pub const USER_AGENT: &str = "listacompra-ingestor/0.1 (+https://github.com/RamonDonadeu/buyit)";

pub fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(60))
        .connect_timeout(Duration::from_secs(15))
        .build()
        .expect("http client")
}

/// `value ?? null` for a JSON string field.
pub fn str_field(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}
