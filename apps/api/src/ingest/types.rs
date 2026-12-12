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
