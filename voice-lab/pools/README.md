# Pools

A pool is a set of posts in one voice, for the `pool:<name>` condition. Each
call draws a few at random, different ones each time, and asks for the next
post written the same way. Nothing describes the voice; the posts are the
description.

Put a pool in this folder as `<name>.txt`: one post after another with a line
of three dashes between them. A line that starts with `//` is a note and is
left out.

    // posts i wrote in the voice i want poe to have
    forty photos on flashes today. nine came off iphones.
    ---
    someone made a record type called yawn

    i have read it twice
    ---
    ...

Write at least 30, and write them yourself. A pool of posts a model wrote
teaches a model what it already does. In the first pilot,
`pool:poe.atpota.to`, which draws from Poe's own earlier posts, shared more
shape than the current prompt on both models tried, and about a tenth of its
phrases were lifted straight from the samples.

A pool is also a yardstick. `npm run lab -- report <run> --people <name>`
measures a run beside it, and posts written by a person from the same fact
sheets in `fixtures/posts.json` are the fairest reference the lab can have.

`pool:<account>` also works for any account already fetched (`npm run lab --
fetch <account>`), using its posts from before the first task's date. Those
posts are sent to the model as samples, so only use an account whose owner
would be glad of that.
