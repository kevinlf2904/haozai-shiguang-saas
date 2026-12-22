import test from "node:test";
import assert from "node:assert/strict";
import { deriveTrackingToken, hashTrackingToken } from "../../src/lib/order-tracking-crypto.mjs";
import { forgetReadyDevices, notifyOrderReady } from "../../src/lib/ready-notice.mjs";

const secret = "test-order-tracking-key-material-32-bytes-min";
const env = {
  VAPID_PUBLIC_KEY: "public-key", VAPID_PRIVATE_KEY: "private-key", VAPID_SUBJECT: "mailto:ops@example.test",
  ORDER_TRACKING_HMAC_KEYS: JSON.stringify({ 1: secret }), ORDER_TRACKING_HMAC_ACTIVE_KEY_VERSION: "1",
};
const idempotencyKey = "71d0a7e0-1900-4000-8000-000000000001";
const token = deriveTrackingToken("laozhang", idempotencyKey, secret);
const device = n => ({ endpoint: "https://fcm.googleapis.com/fcm/send/" + n, p256dh: "k", auth_secret: "a" });

/** Stands in for the database: the first delete returns the devices, later ones find none. */
function database({ devices = [device(1)], fulfillment = "takeaway", link = {}, deleteError = null } = {}) {
  const answers = {
    order_ready_subscriptions: () => ({ data: deleteError ? null : devices.splice(0), error: deleteError }),
    orders: () => ({ data: { order_number: 42, fulfillment, customer_name: "王小明", tenants: { name: "老張麵店", slug: "laozhang" } } }),
    public_order_tracking: () => ({ data: { token_hash: hashTrackingToken(token, secret), key_version: 1, ...link } }),
    public_order_idempotency: () => ({ data: { idempotency_key: idempotencyKey } }),
  };
  return { from: table => {
    const builder = { then: (resolve, reject) => Promise.resolve(answers[table]()).then(resolve, reject) };
    for (const method of ["delete", "select", "eq", "maybeSingle"]) builder[method] = () => builder;
    return builder;
  } };
}

function pushService(statusFor = () => 0) {
  const sent = [];
  return { sent, async sendNotification(subscription, payload) {
    sent.push(JSON.parse(payload));
    const statusCode = statusFor(subscription.endpoint);
    if (statusCode) throw Object.assign(new Error("push failed"), { statusCode });
  } };
}

test("a waiting device is told once, with a link to its own order and nothing about the customer", async () => {
  const supabase = database();
  const sender = pushService();
  assert.equal(await notifyOrderReady({ supabase, orderId: "o1", env, sender }), "sent");
  assert.equal(await notifyOrderReady({ supabase, orderId: "o1", env, sender }), "none");
  assert.deepEqual(sender.sent, [{
    title: "老張麵店｜餐點好了 #42", body: "可以來取餐了，取餐時請告訴店員訂單編號。", url: "/order/" + token, tag: "ready-o1",
  }]);
});

test("a dine-in customer is not asked to come and collect", async () => {
  const sender = pushService();
  await notifyOrderReady({ supabase: database({ fulfillment: "dine_in" }), orderId: "o1", env, sender });
  assert.equal(sender.sent[0].body, "您的餐點已經準備好了。");
});

test("the store is told whether the notification got through", async () => {
  const run = (options, sender, more = env) => notifyOrderReady({ supabase: database(options), orderId: "o1", env: more, sender });
  const oneGone = pushService(endpoint => endpoint.endsWith("/1") ? 410 : 0);
  assert.equal(await run({ devices: [device(1), device(2)] }, oneGone), "sent");
  assert.equal(await run({}, pushService(() => 500)), "failed");
  assert.equal(await run({}, pushService(), {}), "failed");
  assert.equal(await run({ devices: [] }, pushService()), "none");
  // Before its migration there is no table, so nobody can be waiting.
  assert.equal(await run({ deleteError: { code: "PGRST205", message: "no table" } }, pushService()), "none");
  assert.equal(await run({ deleteError: { code: "57014", message: "timeout" } }, pushService()), "failed");
});

test("a link that does not match its hash is never sent; the menu opens instead", async () => {
  for (const link of [{ token_hash: "0".repeat(64) }, { key_version: 9 }]) {
    const sender = pushService();
    assert.equal(await notifyOrderReady({ supabase: database({ link }), orderId: "o1", env, sender }), "sent");
    assert.equal(sender.sent[0].url, "/store/laozhang");
  }
});

test("marking an order never fails because of the notification", async () => {
  const broken = { from() { throw new Error("database is down"); } };
  assert.equal(await notifyOrderReady({ supabase: broken, orderId: "o1", env, sender: pushService() }), "failed");
  await forgetReadyDevices({ supabase: broken, orderId: "o1" });
});
