//! Needs Postgres (DATABASE_URL). Does not need the catalog.

mod common;

use axum::http::StatusCode;
use common::TestApp;
use serde_json::{json, Value};

struct Home {
    app: TestApp,
    ana: String,
    id: String,
}

impl Home {
    async fn new() -> Self {
        let app = TestApp::new().await;
        let ana = app.signup("Ana").await;
        let id = app.get("/households", &ana).await.body[0]["id"].as_str().unwrap().to_string();
        Home { app, ana, id }
    }

    async fn join(&self, name: &str) -> String {
        let guest = self.app.signup(name).await;
        let invite = self.app.call("POST", &format!("/households/{}/invites", self.id), Some(&self.ana), None).await;
        let res = self.app.call("POST", "/households/join", Some(&guest), Some(json!({ "code": invite.body["code"] }))).await;
        assert_eq!(res.status, StatusCode::OK);
        guest
    }

    async fn recipe(&self, name: &str) -> String {
        let uri = format!("/households/{}/recipes", self.id);
        self.app.call("POST", &uri, Some(&self.ana), Some(json!({ "name": name }))).await.body["id"].as_str().unwrap().to_string()
    }

    async fn add(&self, who: &str, entry: Value) -> String {
        let res = self.app.call("POST", &format!("/households/{}/menu", self.id), Some(who), Some(entry)).await;
        assert_eq!(res.status, StatusCode::CREATED, "{:?}", res.body);
        res.body["id"].as_str().unwrap().to_string()
    }

    async fn week(&self, from: &str, to: &str) -> Value {
        let res = self.app.get(&format!("/households/{}/menu?from={from}&to={to}", self.id), &self.ana).await;
        assert_eq!(res.status, StatusCode::OK, "{:?}", res.body);
        res.body
    }
}

/// What each entry shows: the recipe's name or the text.
fn shown(week: &Value) -> Vec<(String, String, String)> {
    week["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            let what = e["recipe"]["name"].as_str().or(e["text"].as_str()).unwrap();
            (e["date"].as_str().unwrap().into(), e["meal"].as_str().unwrap().into(), what.into())
        })
        .collect()
}

fn row(date: &str, meal: &str, what: &str) -> (String, String, String) {
    (date.into(), meal.into(), what.into())
}

#[tokio::test]
async fn members_plan_meals_entry_by_entry() {
    let home = Home::new().await;
    let leo = home.join("Leo").await;
    let soup = home.recipe("Sopa").await;
    let day = "2026-12-31";
    let (first, second) = tokio::join!(
        home.add(&home.ana, json!({ "date": day, "meal": "lunch", "recipeId": soup })),
        home.add(&leo, json!({ "date": day, "meal": "lunch", "text": " sobras " })),
    );
    home.add(&leo, json!({ "date": "2027-01-01", "meal": "breakfast", "text": "fuera" })).await;

    let week = home.week("2026-12-28", "2027-01-03").await;
    assert_eq!(week["householdSize"], 2);
    let mut lunch = shown(&week);
    assert_eq!(lunch.pop().unwrap(), row("2027-01-01", "breakfast", "fuera"));
    lunch.sort();
    assert_eq!(lunch, [row(day, "lunch", "Sopa"), row(day, "lunch", "sobras")]);

    // Whatever order they landed in, moving the second one up puts it first.
    let order = |week: Value| shown(&week).into_iter().map(|e| e.2).collect::<Vec<_>>();
    let before = order(home.week(day, day).await);
    let last = if before[1] == "Sopa" { &first } else { &second };
    for _ in 0..2 {
        let res = home.app.call("PATCH", &format!("/menu/{last}"), Some(&leo), Some(json!({ "move": -1 }))).await;
        assert_eq!(res.status, StatusCode::NO_CONTENT, "{:?}", res.body);
    }
    assert_eq!(order(home.week(day, day).await), [before[1].clone(), before[0].clone()]);

    let res = home.app.call("DELETE", &format!("/menu/{last}"), Some(&home.ana), None).await;
    assert_eq!(res.status, StatusCode::NO_CONTENT);
    assert_eq!(order(home.week(day, day).await), [before[0].clone()]);
}

#[tokio::test]
async fn diners_default_to_the_household_and_can_be_set_per_meal() {
    let home = Home::new().await;
    let uri = format!("/households/{}/menu/diners", home.id);
    for diners in [6, 4] {
        let body = json!({ "date": "2027-03-28", "meal": "dinner", "diners": diners });
        assert_eq!(home.app.call("PUT", &uri, Some(&home.ana), Some(body)).await.status, StatusCode::NO_CONTENT);
    }
    let day = home.week("2027-03-28", "2027-03-28").await;
    assert_eq!(day["diners"], json!([{ "date": "2027-03-28", "meal": "dinner", "diners": 4 }]));
    let reset = json!({ "date": "2027-03-28", "meal": "dinner" });
    assert_eq!(home.app.call("PUT", &uri, Some(&home.ana), Some(reset)).await.status, StatusCode::NO_CONTENT);
    assert_eq!(home.week("2027-03-28", "2027-03-28").await["diners"], json!([]));
}

#[tokio::test]
async fn deleting_a_recipe_leaves_its_name_on_the_menu() {
    let home = Home::new().await;
    let stew = home.recipe("Cocido").await;
    home.add(&home.ana, json!({ "date": "2026-12-07", "meal": "lunch", "recipeId": stew })).await;
    let recipe = format!("/recipes/{stew}");
    assert_eq!(home.app.get(&recipe, &home.ana).await.body["menuUses"], 1);

    assert_eq!(home.app.call("DELETE", &recipe, Some(&home.ana), None).await.status, StatusCode::NO_CONTENT);
    let week = home.week("2026-12-07", "2026-12-07").await;
    assert_eq!(week["entries"][0]["recipe"], Value::Null);
    assert_eq!(week["entries"][0]["text"], "Cocido");
}

#[tokio::test]
async fn outsiders_and_bad_requests_are_refused() {
    let home = Home::new().await;
    let eve = home.app.signup("Eve").await;
    let entry = home.add(&home.ana, json!({ "date": "2026-12-07", "meal": "lunch", "text": "pizza" })).await;
    let base = format!("/households/{}/menu", home.id);
    let good = json!({ "date": "2026-12-07", "meal": "lunch", "text": "x" });
    for (method, uri, body) in [
        ("GET", format!("{base}?from=2026-12-07&to=2026-12-13"), None),
        ("POST", base.clone(), Some(good.clone())),
        ("PUT", format!("{base}/diners"), Some(json!({ "date": "2026-12-07", "meal": "lunch", "diners": 3 }))),
        ("PATCH", format!("/menu/{entry}"), Some(json!({ "move": 1 }))),
        ("DELETE", format!("/menu/{entry}"), None),
    ] {
        assert_eq!(home.app.call(method, &uri, Some(&eve), body).await.status, StatusCode::NOT_FOUND, "{method} {uri}");
    }

    // Somebody else's recipe cannot be planned.
    let theirs = home.app.get("/households", &eve).await.body[0]["id"].as_str().unwrap().to_string();
    let recipe = home.app.call("POST", &format!("/households/{theirs}/recipes"), Some(&eve), Some(json!({ "name": "x" }))).await;
    let body = json!({ "date": "2026-12-07", "meal": "lunch", "recipeId": recipe.body["id"] });
    assert_eq!(home.app.call("POST", &base, Some(&home.ana), Some(body)).await.status, StatusCode::NOT_FOUND);

    for body in [
        json!({ "date": "2026-12-07", "meal": "lunch" }),
        json!({ "date": "2026-12-07", "meal": "snack", "text": "x" }),
        json!({ "date": "7/12/2026", "meal": "lunch", "text": "x" }),
    ] {
        assert_eq!(home.app.call("POST", &base, Some(&home.ana), Some(body.clone())).await.status, StatusCode::BAD_REQUEST, "{body}");
    }
    for query in ["", "?from=2026-12-07", "?from=2026-12-08&to=2026-12-07", "?from=2026-01-01&to=2026-12-31"] {
        assert_eq!(home.app.get(&format!("{base}{query}"), &home.ana).await.status, StatusCode::BAD_REQUEST, "{query}");
    }
}

#[tokio::test]
async fn gathers_the_ingredients_of_the_chosen_days_scaled_to_each_meal() {
    let home = Home::new().await;
    let uri = format!("/households/{}/recipes", home.id);
    let recipe = |name: &str, servings: i32, ingredients: Value| {
        let body = json!({ "name": name, "servings": servings, "ingredients": ingredients });
        let (app, ana, uri) = (&home.app, &home.ana, uri.clone());
        async move { app.call("POST", &uri, Some(ana), Some(body)).await.body["id"].clone() }
    };
    // The household has two members.
    let paella = recipe("Paella", 2, json!([{ "name": "arroz", "quantity": 300, "unit": "g" }, { "name": "sal", "unit": "al gusto" }])).await;
    let risotto = recipe("Risotto", 4, json!([{ "name": "arroz", "quantity": 800, "unit": "g" }])).await;

    home.add(&home.ana, json!({ "date": "2026-12-07", "meal": "lunch", "recipeId": paella })).await;
    home.add(&home.ana, json!({ "date": "2026-12-07", "meal": "dinner", "recipeId": risotto })).await;
    home.add(&home.ana, json!({ "date": "2026-12-08", "meal": "lunch", "recipeId": paella })).await;
    home.add(&home.ana, json!({ "date": "2026-12-08", "meal": "dinner", "text": "fuera" })).await;
    home.add(&home.ana, json!({ "date": "2026-12-09", "meal": "lunch", "recipeId": risotto })).await;
    // Six eat on the second day's lunch.
    let diners = json!({ "date": "2026-12-08", "meal": "lunch", "diners": 6 });
    home.app.call("PUT", &format!("/households/{}/menu/diners", home.id), Some(&home.ana), Some(diners)).await;

    let base = format!("/households/{}/menu/ingredients", home.id);
    let res = home.app.get(&format!("{base}?days=2026-12-07,2026-12-08"), &home.ana).await;
    assert_eq!(res.status, StatusCode::OK, "{:?}", res.body);
    assert_eq!(
        res.body["ingredients"],
        json!([
            // 300 for two diners, plus three times that for six.
            { "name": "arroz", "quantity": 1200.0, "unit": "g", "source": "Paella" },
            { "name": "sal", "quantity": null, "unit": "al gusto", "source": "Paella" },
            { "name": "arroz", "quantity": 400.0, "unit": "g", "source": "Risotto" },
        ])
    );

    let empty = home.app.get(&format!("{base}?days=2026-12-10"), &home.ana).await;
    assert_eq!(empty.body["ingredients"], json!([]));
    for query in ["", "?days=", "?days=2026-12-07,mañana"] {
        assert_eq!(home.app.get(&format!("{base}{query}"), &home.ana).await.status, StatusCode::BAD_REQUEST, "{query}");
    }
    let eve = home.app.signup("Eve").await;
    assert_eq!(home.app.get(&format!("{base}?days=2026-12-07"), &eve).await.status, StatusCode::NOT_FOUND);
}
