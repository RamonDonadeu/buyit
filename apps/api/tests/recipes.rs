//! Needs Postgres (DATABASE_URL). Does not need the catalog.

mod common;

use axum::http::StatusCode;
use common::TestApp;
use listacompra_api::photos::Photos;
use serde_json::{json, Value};

async fn household(app: &TestApp, token: &str) -> String {
    app.get("/households", token).await.body[0]["id"].as_str().unwrap().to_string()
}

/// Adds `guest` to the household of `owner` through an invite code.
async fn join(app: &TestApp, household: &str, owner: &str, guest: &str) {
    let invite = app.call("POST", &format!("/households/{household}/invites"), Some(owner), None).await;
    let res = app.call("POST", "/households/join", Some(guest), Some(json!({ "code": invite.body["code"] }))).await;
    assert_eq!(res.status, StatusCode::OK, "{:?}", res.body);
}

fn paella() -> Value {
    json!({
        "name": "  Paella de verduras ",
        "servings": 4,
        "steps": "Sofreír y cocer.",
        "prepMinutes": 45,
        "tags": ["Comida", "Vegana", "Comida"],
        "ingredients": [
            { "name": "arroz", "quantity": 300, "unit": "g" },
            { "name": "caldo", "quantity": 0.75, "unit": "l" },
            { "name": "sal", "quantity": 3, "unit": "al gusto" },
            { "name": "pimiento", "unit": "ud" }
        ]
    })
}

async fn create(app: &TestApp, token: &str, household: &str, body: Value) -> Value {
    let res = app.call("POST", &format!("/households/{household}/recipes"), Some(token), Some(body)).await;
    assert_eq!(res.status, StatusCode::CREATED, "{:?}", res.body);
    res.body
}

#[tokio::test]
async fn members_share_recipes() {
    let app = TestApp::new().await;
    let ana = app.signup("Ana").await;
    let leo = app.signup("Leo").await;
    let home = household(&app, &ana).await;
    join(&app, &home, &ana, &leo).await;

    let created = create(&app, &ana, &home, paella()).await;
    let id = created["id"].as_str().unwrap();
    assert_eq!(created["name"], "Paella de verduras");
    assert_eq!(created["tags"], json!(["Comida", "Vegana"]));
    assert_eq!(
        created["ingredients"],
        json!([
            { "name": "arroz", "quantity": 300.0, "unit": "g" },
            { "name": "caldo", "quantity": 0.75, "unit": "l" },
            { "name": "sal", "quantity": null, "unit": "al gusto" },
            { "name": "pimiento", "quantity": null, "unit": "ud" }
        ])
    );

    assert_eq!(app.get(&format!("/recipes/{id}"), &leo).await.body, created);

    let changed = json!({ "name": "Arroz", "servings": 2, "ingredients": [{ "name": "arroz", "quantity": 150, "unit": "g" }] });
    let res = app.call("PUT", &format!("/recipes/{id}"), Some(&leo), Some(changed)).await;
    assert_eq!(res.status, StatusCode::OK, "{:?}", res.body);
    let seen = app.get(&format!("/recipes/{id}"), &ana).await.body;
    assert_eq!(seen["name"], "Arroz");
    assert_eq!(seen["steps"], "");
    assert_eq!(seen["prepMinutes"], Value::Null);
    assert_eq!(seen["ingredients"].as_array().unwrap().len(), 1);

    let res = app.call("DELETE", &format!("/recipes/{id}"), Some(&leo), None).await;
    assert_eq!(res.status, StatusCode::NO_CONTENT);
    assert_eq!(app.get(&format!("/recipes/{id}"), &ana).await.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn outsiders_cannot_see_or_change_them() {
    let app = TestApp::new().await;
    let ana = app.signup("Ana").await;
    let eve = app.signup("Eve").await;
    let home = household(&app, &ana).await;
    let id = create(&app, &ana, &home, paella()).await["id"].as_str().unwrap().to_string();

    let recipe = format!("/recipes/{id}");
    let all = format!("/households/{home}/recipes");
    for (method, uri, body) in [
        ("GET", &recipe, None),
        ("PUT", &recipe, Some(paella())),
        ("DELETE", &recipe, None),
        ("GET", &all, None),
        ("POST", &all, Some(paella())),
    ] {
        let res = app.call(method, uri, Some(&eve), body).await;
        assert_eq!(res.status, StatusCode::NOT_FOUND, "{method} {uri}");
    }
    assert_eq!(app.call("GET", &recipe, None, None).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(app.get(&recipe, &ana).await.body["name"], "Paella de verduras");
}

#[tokio::test]
async fn only_the_name_is_required_and_servings_default_to_the_household_size() {
    let app = TestApp::new().await;
    let ana = app.signup("Ana").await;
    let home = household(&app, &ana).await;
    app.call("PATCH", &format!("/households/{home}"), Some(&ana), Some(json!({ "size": 5 }))).await;

    let created = create(&app, &ana, &home, json!({ "name": "Tostadas" })).await;
    assert_eq!(created["servings"], 5);
    assert_eq!(created["ingredients"], json!([]));

    // An update replaces the whole recipe, so there is nothing to default from.
    let uri = format!("/recipes/{}", created["id"].as_str().unwrap());
    let res = app.call("PUT", &uri, Some(&ana), Some(json!({ "name": "Tostadas" }))).await;
    assert_eq!(res.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn rejects_invalid_values() {
    let app = TestApp::new().await;
    let ana = app.signup("Ana").await;
    let home = household(&app, &ana).await;
    let uri = format!("/households/{home}/recipes");
    for body in [
        json!({ "name": "  " }),
        json!({ "name": "x", "servings": 0 }),
        json!({ "name": "x", "prepMinutes": 2000 }),
        json!({ "name": "x", "tags": ["Brunch"] }),
        json!({ "name": "x", "ingredients": [{ "name": "arroz", "unit": "sacos" }] }),
        json!({ "name": "x", "ingredients": [{ "name": "arroz", "unit": "g", "quantity": -1 }] }),
        json!({ "name": "x", "ingredients": "arroz" }),
    ] {
        let res = app.call("POST", &uri, Some(&ana), Some(body.clone())).await;
        assert_eq!(res.status, StatusCode::BAD_REQUEST, "{body}");
        assert_eq!(res.body["error"], "invalid_input");
    }
    let res = app.call("POST", &uri, Some(&ana), Some(json!({ "name": "x", "ingredients": [{ "unit": "g" }] }))).await;
    assert_eq!(res.body["issues"][0]["path"], json!(["ingredients", 0, "name"]));
    assert_eq!(app.get(&uri, &ana).await.body, json!([]));
}

#[tokio::test]
async fn searches_by_name_and_filters_by_tags() {
    let app = TestApp::new().await;
    let ana = app.signup("Ana").await;
    let home = household(&app, &ana).await;
    create(&app, &ana, &home, paella()).await;
    create(&app, &ana, &home, json!({ "name": "Crema de calabacín", "tags": ["Cena", "Vegana"] })).await;
    create(&app, &ana, &home, json!({ "name": "100% cacao", "tags": ["Postre"] })).await;

    let names = |body: Value| -> Vec<String> {
        body.as_array().unwrap().iter().map(|r| r["name"].as_str().unwrap().to_string()).collect()
    };
    let base = format!("/households/{home}/recipes");
    assert_eq!(names(app.get(&base, &ana).await.body), ["100% cacao", "Crema de calabacín", "Paella de verduras"]);
    assert_eq!(names(app.get(&format!("{base}?q=CALABACIN"), &ana).await.body), ["Crema de calabacín"]);
    assert_eq!(names(app.get(&format!("{base}?q=%25"), &ana).await.body), ["100% cacao"]);
    assert_eq!(names(app.get(&format!("{base}?tags=Vegana"), &ana).await.body), ["Crema de calabacín", "Paella de verduras"]);
    assert_eq!(names(app.get(&format!("{base}?tags=Vegana,Cena"), &ana).await.body), ["Crema de calabacín"]);
    assert_eq!(app.get(&format!("{base}?q=nada"), &ana).await.body, json!([]));
    assert_eq!(app.get(&base, &ana).await.body[2]["ingredientCount"], 4);
}

/// A structurally valid JPEG with EXIF metadata; the API does not decode the pixels.
fn jpeg(marker: u8) -> Vec<u8> {
    let mut out = vec![0xFF, 0xD8, 0xFF, 0xE1, 0, 10];
    out.extend_from_slice(b"Exif GPS");
    out.extend_from_slice(&[0xFF, 0xC0, 0, 8, 8, 0, 10, 0, 20, 0]);
    out.extend_from_slice(&[0xFF, 0xDA, 0, 3, 0, marker, 0xFF, 0xD9]);
    out
}

#[tokio::test]
async fn a_photo_is_stored_without_metadata_replaced_and_removed() {
    let app = TestApp::new().await;
    let ana = app.signup("Ana").await;
    let home = household(&app, &ana).await;
    let id = create(&app, &ana, &home, paella()).await["id"].as_str().unwrap().to_string();
    let upload = format!("/recipes/{id}/photo");
    let file = |name: &str| std::path::Path::new(&common::photos_dir()).join(name);

    let (status, _, body) = app.bytes("PUT", &upload, Some(&ana), jpeg(1)).await;
    assert_eq!(status, StatusCode::OK);
    let first = serde_json::from_slice::<Value>(&body).unwrap()["photo"].as_str().unwrap().to_string();
    assert_eq!(app.get(&format!("/households/{home}/recipes"), &ana).await.body[0]["photo"], first.as_str());

    // Served without a session, cacheable forever and without the EXIF block.
    let (status, headers, served) = app.bytes("GET", &format!("/photos/{first}"), None, vec![]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers["content-type"], "image/jpeg");
    assert_eq!(headers["cache-control"], "public, max-age=31536000, immutable");
    assert_eq!(served.len(), jpeg(1).len() - 12);
    assert!(!served.windows(4).any(|w| w == b"Exif"));

    let (_, _, body) = app.bytes("PUT", &upload, Some(&ana), jpeg(2)).await;
    let second = serde_json::from_slice::<Value>(&body).unwrap()["photo"].as_str().unwrap().to_string();
    assert_ne!(first, second);
    assert!(!file(&first).exists() && file(&second).exists());
    assert_eq!(app.bytes("GET", &format!("/photos/{first}"), None, vec![]).await.0, StatusCode::NOT_FOUND);

    // Editing the rest of the recipe keeps the photo.
    app.call("PUT", &format!("/recipes/{id}"), Some(&ana), Some(paella())).await;
    assert_eq!(app.get(&format!("/recipes/{id}"), &ana).await.body["photo"], second.as_str());

    let (status, _, body) = app.bytes("DELETE", &upload, Some(&ana), vec![]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(serde_json::from_slice::<Value>(&body).unwrap()["photo"], Value::Null);
    assert!(!file(&second).exists());

    let (_, _, body) = app.bytes("PUT", &upload, Some(&ana), jpeg(3)).await;
    let third = serde_json::from_slice::<Value>(&body).unwrap()["photo"].as_str().unwrap().to_string();
    app.call("DELETE", &format!("/recipes/{id}"), Some(&ana), None).await;
    assert!(!file(&third).exists());
}

#[tokio::test]
async fn rejects_bad_uploads_and_outsiders() {
    let app = TestApp::new().await;
    let ana = app.signup("Ana").await;
    let eve = app.signup("Eve").await;
    let home = household(&app, &ana).await;
    let id = create(&app, &ana, &home, paella()).await["id"].as_str().unwrap().to_string();
    let upload = format!("/recipes/{id}/photo");
    let error = |body: &[u8]| serde_json::from_slice::<Value>(body).unwrap()["error"].clone();

    let (status, _, body) = app.bytes("PUT", &upload, Some(&ana), b"<script>alert(1)</script>".to_vec()).await;
    assert_eq!((status, error(&body)), (StatusCode::BAD_REQUEST, json!("invalid_photo")));
    for size in [1_000_001, 3_000_000] {
        let (status, _, body) = app.bytes("PUT", &upload, Some(&ana), vec![0; size]).await;
        assert_eq!((status, error(&body)), (StatusCode::PAYLOAD_TOO_LARGE, json!("payload_too_large")), "{size}");
    }
    assert_eq!(app.bytes("PUT", &upload, Some(&eve), jpeg(1)).await.0, StatusCode::NOT_FOUND);
    assert_eq!(app.bytes("DELETE", &upload, Some(&eve), vec![]).await.0, StatusCode::NOT_FOUND);
    assert_eq!(app.bytes("PUT", &upload, None, jpeg(1)).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(app.bytes("GET", "/photos/..%2F..%2Fetc%2Fpasswd", None, vec![]).await.0, StatusCode::NOT_FOUND);
    assert_eq!(app.get(&format!("/recipes/{id}"), &ana).await.body["photo"], Value::Null);
}

#[tokio::test]
async fn sweeps_only_old_orphans() {
    let dir = std::env::temp_dir().join(format!("sweep-{}", uuid::Uuid::new_v4().simple()));
    let photos = Photos::new(&dir);
    let kept = photos.save(b"kept").await.unwrap();
    let orphan = photos.save(b"orphan").await.unwrap();
    let recent = photos.save(b"recent").await.unwrap();
    std::fs::write(dir.join("notes.txt"), "not ours").unwrap();
    let long_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(7200);
    for name in [&kept, &orphan, &"notes.txt".to_string()] {
        std::fs::File::options().write(true).open(dir.join(name)).unwrap().set_modified(long_ago).unwrap();
    }

    assert_eq!(photos.sweep(&[kept.clone()].into()).await.unwrap(), 1);
    assert!(dir.join(&kept).exists() && dir.join(&recent).exists() && dir.join("notes.txt").exists());
    assert!(!dir.join(&orphan).exists());
    std::fs::remove_dir_all(dir).unwrap();
}
