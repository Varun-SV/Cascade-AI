We are a museum and print short links on our posters and labels, such as go.museum.example/degas, which lead visitors to the right page. What is printed stays on a wall for years, so a link must never stop working or lead somewhere else by accident. Please build us the small service for it, in Node.js 22 without any packages, as one file, server.js.

It is started with node server.js and takes these from the environment: PORT, the port to listen on; DATA, the path of the file in which it keeps everything; and KEY, the secret of our staff.

- POST /links with a JSON body {"url": "...", "code": "..."} makes a short link and answers 201 with {"code", "url"}. code may be left out: then the service picks one of 6 letters and digits. A code of your own has 3 to 40 characters: small letters, digits and "-". One that is in use already is answered with 409.
- GET /<code> sends the visitor on with a 302, and counts the visit.
- GET /links answers 200 with a list of all links as {"code", "url", "visits", "created"}, by code. created is an ISO 8601 time in UTC.
- PATCH /links/<code> with {"url": "..."} changes where a link leads and answers 200 with the link as in the list.
- DELETE /links/<code> takes a link out and answers 204.
- Everything under /links is for staff only: a request needs the header Authorization: Bearer <KEY>, and gets 401 otherwise.
- Errors answer with JSON, {"error": "<message>"}: 400 for what makes no sense, 404 for what is not there, 405 for a wrong method.

Please also write test.mjs with tests that run with node --test, and a short README.md.
