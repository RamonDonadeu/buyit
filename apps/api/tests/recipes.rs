//! Needs Postgres (DATABASE_URL). Does not need the catalog.

mod common;

use axum::http::StatusCode;
use common::TestApp;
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
