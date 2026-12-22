// The one place to bump on every deploy. sw.js imports this to name its cache,
// and the page compares it with the running worker's to know when to offer a
// refresh, so the two can never drift apart.
self.APP_VERSION = "12";
