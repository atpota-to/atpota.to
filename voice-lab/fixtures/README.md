# Fixtures

Tasks: the facts a post is written from, kept still so that every condition
writes from the same ones.

**`posts.json`** holds 47 tasks made from Poe's own posts of 8 to 29 December
2026: 37 weather posts and 10 free-range ones. `npm run lab -- tasks` asked a
model to read the plain facts out of each post, as a list of labelled values
with none of the post's wording, and kept the post itself as `production`.
A task is only kept when its facts cover every number and name in its post,
so no condition is asked to do with less than production had. The facts are
what one real post chose to say, no more. They were read through once by hand;
`test/fixtures.test.js` checks the rest.

**`replies.json`** holds 30 reply tasks written by hand. The asks are made up,
and so are the numbers, handles and apps ending in `.example`. Nothing in it
is a real person's post. The general statements about the protocol are meant
to be true.

A task:

```json
{
  "id": "weather-2026-12-27-16-01",
  "kind": "weather",
  "at": "2026-12-27T16:01:49.148Z",
  "when": "sunday, 27 december 2026, 16:01 utc",
  "facts": ["accounts posting on flashes.blue, last 24 hours: 200", "photos sampled for EXIF: 40"],
  "mayTag": ["@flashes.blue"],
  "production": "the post that went out"
}
```

`kind` is `weather`, `wander` or `reply`. A reply has `ask` (what the person
wrote) and no `production`. Tasks run in the order of `at`, or the file's
order without it, because each post is written with the ones before it in
view.
