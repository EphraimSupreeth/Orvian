# Orvian AI Life Assistant: Setup Guide (Stage 1 backend)

This guide covers the server side only: the database migration, the `orvian-assistant` Supabase Edge Function and its secrets. The chat screen is not part of this stage.

Never paste an API key into a frontend file, a commit, a chat, a ticket or this document. Keys go only into Supabase secrets (step 4).

---

## 1. Get an OpenAI API key

1. Sign in at https://platform.openai.com and open **Settings → Billing**. Add a payment method and set a monthly spend limit. The assistant will not run without billing.
2. Open **API keys** and choose **Create new secret key**. Give it a name such as `orvian-assistant`.
3. Copy the key once. OpenAI will not show it again. Keep it in your password manager.
4. Choose a model. Check the OpenAI model list in the platform docs and pick a current chat model that your account can use. Do not rely on a model name from an old guide.

## 2. Install and sign in to the Supabase CLI

Install the CLI by following the official guide at https://supabase.com/docs/guides/cli (npm, Homebrew, Scoop or a binary download all work).

Then sign in:

```
supabase login
```

## 3. Link the existing Supabase project

Run this from the root of the Orvian project. The project reference is the subdomain in the Supabase URL used by the app (`bgmljtdsrgycufxvwamv`). The reference is public and is not a secret.

```
supabase link --project-ref bgmljtdsrgycufxvwamv
```

Enter the database password when prompted. If you do not have it, reset it in the Supabase dashboard under **Project Settings → Database**.

## 4. Set the server secrets

Secrets are stored by Supabase and read by the function at runtime. They are never sent to the browser.

```
supabase secrets set OPENAI_API_KEY=<your key from step 1>
supabase secrets set OPENAI_MODEL=<the model ID you chose in step 1>
supabase secrets set ORVIAN_ALLOWED_ORIGIN=<the exact origin of your deployed app, for example https://your-app.example.com>
```

- `OPENAI_API_KEY` is required. Without it, the function returns "not set up yet".
- `OPENAI_MODEL` is required. To change it, set the secret again. It is read on each request, so no frontend change is needed.
- `ORVIAN_ALLOWED_ORIGIN` is strongly recommended. Browsers from other origins are then refused. Use the origin only, with no trailing slash.
- `OPENAI_BASE_URL` is optional. Set it only for a proxy or a compatible endpoint. The default is `https://api.openai.com/v1`.

Check the names (not the values) with:

```
supabase secrets list
```

`SUPABASE_URL` and the Supabase API key used by the function are provided by Supabase automatically. Do not set them yourself, and never set a service-role key for this function.

For local testing only, copy `supabase/functions/.env.example` to `supabase/functions/.env`, fill in the values, and do not commit that file.

## 5. Select and confirm the model

The model is server configuration only. No frontend file names a model.

1. Open the OpenAI platform's model list in the docs and choose a current chat model your account can use.
2. Set it with `supabase secrets set OPENAI_MODEL=<model ID>`. The function reads it on each request, so deploy again only if you also changed code.
3. Confirm it works by running the test in step 9. If the model is wrong or unavailable, the reply is the friendly "not configured correctly" message, and the function logs only the HTTP status (for example `404`).

The function sends `max_completion_tokens`, which current chat models accept. If a model rejects a request (HTTP 400), the function returns `provider_rejected` and does not retry with other settings. Choose a model that accepts this parameter, rather than weakening the limits in code.

## 6. Apply the database migration

The migration file is `supabase/migrations/0008_assistant_foundation.sql`. It creates four tables (`assistant_conversations`, `assistant_messages`, `assistant_journal_consents` and `assistant_chat_requests`, the request claims) and the database functions that claim each request, save each chat exchange in one transaction, and release failed claims (`assistant_claim_request`, `assistant_complete_exchange`, `assistant_release_claim`, `assistant_save_exchange`, `assistant_request_replay`). It is additive. It does not change any existing table, policy or grant, and it changes no data.

1. Open the Supabase dashboard, then **SQL Editor**, then **New query**.
2. Open the migration file, read it, and paste the full contents.
3. Run it. It can be run again safely.
4. Check that the last statement succeeds. The file raises an error if RLS is not enabled on the new tables.

## 7. Deploy the Edge Function

```
supabase functions deploy orvian-assistant
```

The function is deployed with JWT verification on, which is the default. Do not add `--no-verify-jwt`. The function also checks the token itself.

After changing a secret, deploy again so you are sure the new value is in use.

## 8. Verify authentication and account isolation

Use a test account created in the Orvian app and, ideally, a second test account in a different workspace. Do not use real personal data.

**Get a test token (do not share it):**

1. Sign in to the Orvian app with the test account.
2. Open browser developer tools, then the Application or Storage tab, then local storage. Find the Supabase auth entry for the project, and copy the `access_token` value.
3. Store it in a shell variable for this session only, for example `TOKEN=<pasted value>`.

**Get account IDs:** in the SQL editor, run `select a.id, a.name, m.role from public.accounts a join public.account_members m on m.account_id = a.id where m.user_id = '<your test user id>';`. The test user ID is in **Authentication → Users**. Use these IDs as `ACCOUNT_ID` below.

**Checks to run:**

| Check | Expected result |
|---|---|
| Call with no `Authorization` header | `401` with `unauthorized` |
| Call with a made-up token | `401` with `unauthorized` |
| Call with a valid token and an account you are not a member of | `403` with `forbidden_account` |
| Call with a valid token and your own account ID, `action` set to `conversations` | `200`, and only your own conversations |
| Call `messages` with another user's conversation ID | `404` with `not_found` |
| Call with a GET request | `405` |
| Send more than 16 KB of JSON | `413` |

## 9. Test the Edge Function

The function URL is `https://bgmljtdsrgycufxvwamv.supabase.co/functions/v1/orvian-assistant`. Replace `ACCOUNT_ID` with one of your account IDs from step 8.

**Start a conversation:** every chat needs a `requestId`, a new UUID for each send (generate one with `uuidgen`). Reusing the same `requestId` returns the saved exchange without calling OpenAI again. That protects against double sends and network retries. Each request is claimed in the database before OpenAI is called, so only one request per `requestId` calls the model at a time. A simultaneous second send gets `409 request_in_progress` and is not billed.

```
curl -sS -X POST "https://bgmljtdsrgycufxvwamv.supabase.co/functions/v1/orvian-assistant" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"action":"chat","accountId":"ACCOUNT_ID","requestId":"REQUEST_ID","message":"What tasks are open for me today?"}'
```

A successful reply has `"ok": true` and contains `conversationId`, `conversation`, `messages`, `replayed`, and (for a new reply) `sources` and `journalIncluded`. Use the returned `conversationId` in later calls. Replies carry `replayed: true` when they come from an earlier save.

**Continue the conversation:** add `"conversationId":"CONVERSATION_ID"` to the body, with a new `requestId`. If another request changed the conversation while this one was being answered, the function returns `409 conversation_changed` and saves nothing. Send the message again.

**List conversations:** `{"action":"conversations","accountId":"ACCOUNT_ID"}`

**Read messages:** `{"action":"messages","accountId":"ACCOUNT_ID","conversationId":"CONVERSATION_ID"}`

**Rename:** `{"action":"rename","accountId":"ACCOUNT_ID","conversationId":"CONVERSATION_ID","title":"Weekly plan"}`

**Delete:** `{"action":"delete","accountId":"ACCOUNT_ID","conversationId":"CONVERSATION_ID"}`

**Journal access:** consent is stored in `assistant_journal_consents`, one row per user and account. The three states are:

- **Never granted** (no row, or `journal_access = false` with `granted_at` null): journal entries are not read.
- **Granted:** `journal_access = true`, `granted_at` set, `revoked_at` null.
- **Revoked:** `journal_access = false`, `revoked_at` set. The function checks this on every chat, so the next chat after a revoke sends no journal text.

For this test only, grant access in the SQL editor for your own user and account: `insert into public.assistant_journal_consents (account_id, user_id, journal_access, granted_at) values ('ACCOUNT_ID', '<your user id>', true, now()) on conflict (account_id, user_id) do update set journal_access = true, granted_at = now(), revoked_at = null;`. Send a chat and confirm `journalIncluded` is `true`. Revoke it with `update public.assistant_journal_consents set journal_access = false, revoked_at = now() where account_id = 'ACCOUNT_ID' and user_id = '<your user id>';`. The check constraint rejects any other combination.

Each chat sends a request to OpenAI and is billed to your key.

## 10. Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `not_configured` (503) | `OPENAI_API_KEY` or `OPENAI_MODEL` is missing. Run step 4, then deploy again. |
| `provider_config` (503) | The key is wrong or revoked, the billing limit is reached, or the model ID is not available to your account. Check the OpenAI dashboard and set a valid `OPENAI_MODEL`. |
| `rate_limited` (429) from the assistant | OpenAI quota or rate limit. Wait, or raise your limits in OpenAI. |
| `rate_limited` (429) from the function | Too many chats in one minute from one user. Wait a minute. |
| `conversation_changed` (409) | Another request changed the conversation while this one was being answered. Nothing was saved. Send the message again. |
| `request_in_progress` (409) | The same `requestId` is being answered right now. Wait a moment, then check the conversation. Do not send it again as a new request. |
| `request_failed` (409) | The same `requestId` failed three times. Nothing was saved. Send the message again with a new `requestId`. |
| `claim_lost` (409) | The request's claim expired or was taken over before the reply was saved. Nothing was saved. Send the message again with the same `requestId`. |
| `truncated` (502) | The model's reply was cut short, or was too long to store. Nothing was saved. Ask a shorter question. |
| `provider_refused` (422) | The model declined the request. Nothing was saved. Rephrase the request. |
| `provider_rejected` (502) | OpenAI rejected the request, often because the chosen model does not accept a parameter. Check `OPENAI_MODEL` (step 5). |
| `timeout` (504) | The model took more than 25 seconds. Retry, or use a faster model. |
| `provider_unreachable` (502) | The function could not reach OpenAI. Check `OPENAI_BASE_URL` and network access. |
| `server_misconfigured` (500) | The function could not read Supabase's URL or key. Deploy the function again. |
| `unauthorized` (401) | The token expired. Sign in to the app again and copy a fresh token. |
| `forbidden_origin` (403) | The browser origin does not match `ORVIAN_ALLOWED_ORIGIN`. Set the exact origin and deploy again. |
| `database` (500) with a missing table | Migration 0008 has not been applied. Run step 6. |
| Deploy fails with an access-token error | Run `supabase login` again. |
| Deploy fails with a project-not-linked error | Run step 3 again from the project root. |
| Function logs show `assistant provider status 401` | The key in `OPENAI_API_KEY` is invalid. Set a new key with `supabase secrets set`. |

View function logs with `supabase functions logs orvian-assistant`, or in the Supabase dashboard under **Edge Functions**. Logs record error types and HTTP statuses only. They do not contain message text, replies or keys.

## Security summary

- The OpenAI key is a Supabase secret. It is read only by the Edge Function.
- Every request is authenticated with the caller's JWT. The function uses a user-scoped database client, so RLS applies to every read and write. No service-role client is used.
- Account access is checked against `account_members` for every request. The account ID in the request is treated only as a candidate.
- Journal entries are read only when `assistant_journal_consents.journal_access` is `true` for that user and account. The default is `false`.
- Context sent to the model is limited to open tasks, events from yesterday to 14 days ahead, active goals with milestones, active habits with recent logs, relevant or recent notes, and (only when consented) recent journal entries. Each item is shortened.
- Conversations and messages are saved only after the model has replied.

## What is sent to OpenAI

Each chat sends to OpenAI: the system instructions, the new message, up to 20 earlier messages in that conversation, and a context block. The context block holds only the fields the function selects, each shortened: open task titles, priorities and due dates; event titles and times from yesterday to 14 days ahead; active goal titles, progress and milestones; active habit names and recent completion counts; and notes. Notes are sent only when the signed-in user created them (`notes.created_by`). Notes written by other members of the same account are never sent, even though they are visible in the Notes view. Shared account notes may therefore be sent to OpenAI only when the note's author is the person chatting, and then only the matching or most recent of their own notes. Journal entries are sent only when `journal_access` is on, and only the user's own entries.

Do not enable journal access for an account if you do not want that text sent to OpenAI. Turning it off takes effect on the next chat.

OpenAI's handling of API data is governed by its own terms and privacy policy. Before real users rely on this feature, the app's privacy notice should say that assistant requests are processed by OpenAI, and should cover the shared-notes behaviour above.

## Known limits in Stage 1

- The rate limit is held in memory per function instance. It is a brake, not a guarantee. A durable limiter (for example a database counter) can replace it later.
- Simultaneous sends with the same `requestId` cannot both call OpenAI: the claim is taken in the database first. Retries after a reply has been saved cost nothing.
- A claim is held for at most 120 seconds if its worker stops. After that, a retry with the same `requestId` takes over, and the stopped worker's reply is refused as `claim_lost`.
- A failed attempt (for example `truncated` or `provider_error`) releases its claim. The same `requestId` can be retried up to 3 attempts in total. Each retry calls OpenAI again and is billed again.
- A `conversation_changed` (409) or `claim_lost` (409) response means the model call was billed but nothing was saved.
- Replies that OpenAI cuts short (`finish_reason` other than `stop`) are rejected with `truncated` and not saved.
- Revoking journal consent takes effect on the next chat. A chat already in progress may have read the journal before the revoke.
- Only read-only context is used. The assistant cannot change Orvian data yet.
- Time values are in UTC. The user's timezone is not stored in Orvian yet.
