# AB-Labz Splitter

A small self-hosted service for A/B tests. It splits users into variants and writes down who got which one. One container, one SQLite file, no other services.

![The list of experiments in the admin](docs/admin.png)

- Any number of variants with any shares.
- Layers: experiments in one layer never share users, experiments in different layers can overlap.
- You can change how much traffic a running experiment gets. People already in it keep their variant.
- Conditions on your own parameters, such as `geo` or `is_bot`.
- A sample ratio mismatch (SRM) check for every experiment.
- No telemetry. The container sends nothing anywhere.

It does not calculate results. Join the groups with your own data for that.

## Install

```sh
git clone https://github.com/ab-labz-com/ab-labz-splitter.git
cd ab-labz-splitter
cp .env.example .env
```

Set `ADMIN_PASSWORD` in `.env`, at least 12 characters, and start it:

```sh
docker compose up -d
curl http://localhost:8080/health
# {"ok":true}
```

## Settings

| Port | For | By default |
|---|---|---|
| 8080 | your site, backend and apps | open to everyone |
| 8081 | the admin and `/export` | only on the server itself |

Put your own proxy with HTTPS in front of 8080. If it runs on the same server, change `"8080:8080"` to `"127.0.0.1:8080:8080"` in `docker-compose.yml`, so that nobody can go around it. If you open the admin through a proxy too, pass `X-Forwarded-Proto` and `X-Forwarded-For` to it.

The rest is in `.env`. Run `docker compose up -d` after a change.

| Setting | |
|---|---|
| `ADMIN_PASSWORD` | password of the admin, at least 12 characters |
| `USER_ID_WEB` | name of the user ID on the site, for example `user_id` or `ga_client_id` |
| `USER_ID_APP` | name of the user ID in the app, for example `device_id` |
| `EXPORT_TOKEN` | opens `/export`, make one with `openssl rand -hex 32` |
| `ALLOWED_ORIGINS` | sites that may call the splitter from a browser, `*` means any |
| `TZ` | decides when a day starts in the admin charts |

## Connect

Create an experiment in the admin, copy its ID and send one request where the change is:

```sh
curl https://split.example.com/v1/init \
  -d '{"test": "ab-7kq2m-x94hd1pa-rt6", "user": "42", "platform": "web", "params": {"geo": "DE"}}'
# {"variant":"B"}
```

| Field | |
|---|---|
| `test` | the ID of the experiment |
| `user` | the ID of the user, a string |
| `platform` | `web` or `app`, `web` if you leave it out |
| `params` | what you know about the user, for conditions. Optional |

`null` instead of a variant means that the user is not in the experiment. Show the current version then, and also when there is no answer in, say, 2 seconds.

- **User ID.** Send the one that your analytics data has, or you will not be able to join them. It must stay the same from visit to visit. Do not switch to another ID while experiments are running.
- **When to ask.** Exactly where the change is, not when the site or app starts: the request puts the user into the experiment. You can repeat it, the variant stays the same until the experiment stops.
- **Conditions.** A parameter appears in the admin after your code has sent it once. A user without a value does not match. The splitter does not store the values.

Ready functions for PHP, Kotlin and Swift are in [docs/examples.md](docs/examples.md).

### In the browser

`splitter.js` comes from your splitter and sends the request for you. The name in `ids` is the one from `USER_ID_WEB`:

```html
<script src="https://split.example.com/splitter.js"></script>
<script>
  experiment.setup({ ids: { user_id: currentUser.id }, params: { geo: 'DE' } });

  experiment.init('ab-7kq2m-x94hd1pa-rt6').then(variant => {
    if (variant === 'B') showNewButton();
  });
</script>
```

There is also an example [with the Google Analytics client ID](docs/examples.md#google-analytics-client-id).

### See a variant yourself

Open a running experiment in the admin and add your user ID under **See a variant yourself**. On a site with `splitter.js`, `await experiment.id()` in the browser console shows it. This ID gets the variant you choose and is not counted. If it was already in the experiment, its first row stays in the data, so leave it out of the analysis.

## Get the groups

`/export` gives who got which variant, one row per user and experiment:

```sh
curl -H "Authorization: Bearer $EXPORT_TOKEN" \
  "http://localhost:8081/export?after=0&limit=10000"
```

```json
{
  "rows": [
    {
      "id": 1,
      "experiment_id": "ab-7kq2m-x94hd1pa-rt6",
      "experiment_name": "New checkout button",
      "variant": "B",
      "user_id": "42",
      "id_type": "user_id",
      "created_at": "2026-12-30T17:01:27.706Z"
    }
  ],
  "last": 1
}
```

`id` is the row number, not the user. Store it as a number and send the biggest one you have as `after` to get only new rows, up to 10,000 at a time, and repeat until `rows` is empty. Rows never change. Deleting an experiment in the admin deletes its rows here, but not the ones you have already copied. If `last` is below your biggest `id`, the splitter has lost its data and counts from 1 again: use a new table.

For Postgres this is already done. Run the command on a schedule, it creates the table `db_experiments` and adds new rows to it (`TABLE` changes the name):

```sh
docker run --rm --network host \
  -e SPLITTER_URL=http://localhost:8081 \
  -e EXPORT_TOKEN=... \
  -e DATABASE_URL=postgres://user:password@host:5432/db \
  ab-labz-splitter node src/sync.js
```

## Good to know

- **Update:** get the new code into the same folder and run `docker compose up -d --build`. The name of the `data` volume comes from the name of the folder.
- **Backup:** everything is in the `data` volume.
- **One container only.** Several copies cannot share the SQLite file.
- **Fake users:** anyone can send any user ID to port 8080, as with any client-side tool. Limit requests on your proxy if you need to.

## How users are split

1. Someone already in the experiment gets the same variant, whatever has changed since.
2. Someone in another running experiment of the same layer does not enter.
3. For everyone else, a hash of the user and the layer picks an experiment by traffic share.
4. A second, independent hash of the user and the experiment picks the variant.

[Users added by hand](#see-a-variant-yourself) skip all of this: they get the chosen variant, and `null` in the other running experiments of the layer.

When an experiment stops, its users are free for other experiments of the layer.

![Layers in the admin](docs/layers.png)

## Development

Node.js 24.15 or newer.

```sh
npm ci
npm test
ADMIN_PASSWORD=correct-horse-battery npm start
```

The tests include a simulation of the split on tens of thousands of users. To run the `sync` test too, set `TEST_DATABASE_URL` to an empty Postgres.

## How we checked the split

We ran simulations: the real code of the splitter on generated users and metrics. Unless it says otherwise, each check is 5,000 tests of 20,000 users.

**Shares.** With a 50/50 split, the share of variant A should vary as much as it would with a fair coin, and it does.

![Share of variant A in 5,000 tests, next to the curve of a fair coin](docs/split-check.png)

**A/A tests.** Both variants are the same, so any significant difference is a false positive. The p-values should be spread evenly, with about 5% of tests below 0.05. We got 4.7% both in conversion and in revenue per user.

![P-values of 5,000 A/A tests in conversion and revenue per user, spread evenly](docs/aa-check.png)

**ID formats.** The same A/A tests with Google Analytics client IDs (the chart above), UUIDs and sequential numbers. The format should not matter: false positives stayed between 4.7% and 5.5%, and every 95% interval includes 5%.

![Share of false positives for three ID formats and two metrics, all near 5%](docs/aa-formats.png)

**Layers.** Tests in one layer should never share a user: of 100,000 users, none got into two. A variant in one layer should not depend on the variant in another: over 1,000 runs, users of every variant were split 50/25/25 in the test of the other layer.

![Variants in the test of another layer, the same 50/25/25 for every variant of three tests](docs/layers-check.png)

**A real effect.** We made conversion in B higher, 11.2% instead of 10%. By the power formula, 79% of such tests should find it at p < 0.05, and 80% did.

![Measured difference in conversion: around zero in A/A tests, around 1.2 pp in A/B tests](docs/effect-check.png)

This checks the split, not your setup. Before the first real test, run an A/A test on your own site or app.

## License

[MIT](LICENSE). The AB-Labz name and logo are not part of it, please do not use them for your own product.
