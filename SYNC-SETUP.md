# Cloud sync setup (free Firebase project, about 10 minutes)

Do this once, on a computer. Firebase's free "Spark" plan is enough and needs no credit card.

1. Go to https://console.firebase.google.com and click **Create a project**. Name it `trade-review`. You can turn Google Analytics off.
2. **Turn on email login:** in the left menu, open **Build › Authentication**, click **Get started**, choose **Email/Password**, switch it on, and click **Save**.
3. **Create the database:** open **Build › Firestore Database**, click **Create database**, pick a location near you, and choose **production mode**.
4. **Lock it to your account:** in Firestore, open the **Rules** tab, replace everything with the rules below, and click **Publish**.

   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /users/{userId}/{document=**} {
         allow read, write: if request.auth != null && request.auth.uid == userId;
       }
     }
   }
   ```

5. **Get the web config:** click the gear icon › **Project settings**. Under **Your apps**, click the web icon `</>`, give it a nickname (Trade Review), and skip Firebase Hosting. Copy the `firebaseConfig = { ... }` block it shows. It is not a password: it only identifies your project. Access is protected by your login and the rules above.
6. **Connect the app:** either send the config block to Claude so it's built into the app (then each device only needs your email and password), or paste it yourself in the app under **More › Cloud sync** on each device.
7. **Create your account:** in the app, open **More › Cloud sync**, enter an email and password, and tap **Create account**. On your other devices, tap **Sign in** with the same email and password.
8. **Optional, recommended:** after creating your account, go to **Authentication › Settings › User actions** and untick **Enable create (sign-up)**, so nobody else can create an account in your project.

What syncs: imported fills, manual trades, patterns, stops, targets and notes, and import column settings.
What stays on each device: the Alpaca chart key and the saved chart data.
