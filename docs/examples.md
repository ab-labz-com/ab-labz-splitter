# Examples

Ready code for the [request](../README.md#connect). Change `split.example.com` to your address. The functions return `null` or `nil` when the user is not in the experiment or the splitter did not answer.

## PHP

1. Create the file `experiment.php` next to your other shared functions:

   ```php
   <?php

   function experiment(string $test, string $user, array $params = [], string $platform = 'web'): ?string {
       $http = stream_context_create(['http' => [
           'method' => 'POST',
           'timeout' => 2,
           'content' => json_encode(['test' => $test, 'user' => $user, 'platform' => $platform, 'params' => (object) $params]),
       ]]);
       $answer = @file_get_contents('https://split.example.com/v1/init', false, $http);
       return $answer ? json_decode($answer, true)['variant'] : null;
   }
   ```

2. Where the change is:

   ```php
   require_once 'experiment.php';

   $variant = experiment('ab-7kq2m-x94hd1pa-rt6', $userId, ['geo' => 'DE']);

   if ($variant === 'B') {
       showNewButton();
   } else {
       showOldButton(); // variant A, and everyone who is not in the experiment
   }
   ```

If the change is in the app, add `'app'` and return the variant to the app in your usual answer:

```php
$variant = experiment('ab-7kq2m-x94hd1pa-rt6', $deviceId, ['geo' => 'DE'], 'app');
```

## Android

1. Create the file `Experiment.kt` next to your other Kotlin files, in `app/src/main/java/...`. Keep the `package` line that Android Studio adds at the top:

   ```kotlin
   import java.net.HttpURLConnection
   import java.net.URL
   import kotlinx.coroutines.Dispatchers
   import kotlinx.coroutines.withContext
   import org.json.JSONObject

   suspend fun experiment(test: String, user: String, params: Map<String, String> = emptyMap()): String? =
       withContext(Dispatchers.IO) {
           try {
               val body = JSONObject()
                   .put("test", test)
                   .put("user", user)
                   .put("platform", "app")
                   .put("params", JSONObject(params))
               val http = URL("https://split.example.com/v1/init").openConnection() as HttpURLConnection
               http.requestMethod = "POST"
               http.connectTimeout = 2000
               http.readTimeout = 2000
               http.doOutput = true
               http.outputStream.use { it.write(body.toString().toByteArray()) }
               val answer = JSONObject(http.inputStream.bufferedReader().use { it.readText() })
               if (answer.isNull("variant")) null else answer.getString("variant")
           } catch (e: Exception) {
               null
           }
       }
   ```

2. Where the change is, in an activity or a fragment:

   ```kotlin
   lifecycleScope.launch {
       val variant = experiment("ab-7kq2m-x94hd1pa-rt6", deviceId, mapOf("geo" to "DE"))

       if (variant == "B") {
           showNewButton()
       } else {
           showOldButton() // variant A, and everyone who is not in the experiment
       }
   }
   ```

The app needs the `INTERNET` permission and `kotlinx-coroutines-android`, most apps already have both.

## iOS

1. Create the file `Experiment.swift` in your app target:

   ```swift
   import Foundation

   func experiment(_ test: String, user: String, params: [String: String] = [:]) async -> String? {
       var request = URLRequest(url: URL(string: "https://split.example.com/v1/init")!)
       request.httpMethod = "POST"
       request.timeoutInterval = 2
       let body: [String: Any] = ["test": test, "user": user, "platform": "app", "params": params]
       request.httpBody = try? JSONSerialization.data(withJSONObject: body)

       guard let (data, _) = try? await URLSession.shared.data(for: request),
             let answer = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
       else { return nil }
       return answer["variant"] as? String
   }
   ```

2. Where the change is, for example in `viewDidLoad` of the screen:

   ```swift
   Task {
       let variant = await experiment("ab-7kq2m-x94hd1pa-rt6", user: deviceId, params: ["geo": "DE"])

       if variant == "B" {
           showNewButton()
       } else {
           showOldButton() // variant A, and everyone who is not in the experiment
       }
   }
   ```

It needs iOS 15 or newer.

## Google Analytics client ID

In the BigQuery export of Google Analytics this ID is `user_pseudo_id`.

1. Set `USER_ID_WEB=ga_client_id` in `.env` and run `docker compose up -d`.

2. Add this to the `<head>`:

   ```html
   <script src="https://split.example.com/splitter.js"></script>
   ```

3. Where the change is, after the Google Analytics tag and with your own `G-` number:

   ```js
   gtag('get', 'G-XXXXXXXXXX', 'client_id', clientId => {
     experiment.setup({ ids: { ga_client_id: clientId }, params: { geo: 'DE' } });
     experiment.init('ab-7kq2m-x94hd1pa-rt6').then(variant => {
       if (variant === 'B') showNewButton();
     });
   });
   ```

If Google Analytics is blocked in the browser, the user stays out of the experiment and sees the current version. If you ask for cookie consent, run this only after the user agrees: without consent the ID can be new on every page.
