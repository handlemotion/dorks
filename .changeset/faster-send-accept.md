---
"@dorks/desktop": patch
---

Messages reach the server about four times faster

A sent message is confirmed in about a quarter of the time it took. Sending to a sleeping worker is just as quick: the message is accepted right away and the worker picks it up once it is awake.
