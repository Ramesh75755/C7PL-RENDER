firebase.initializeApp({
  apiKey: "AIzaSyD2QzpRJpxAzOWVa1GXyu8KUsiO5I6F4tA",
  authDomain: "c7pl-private-75d54.firebaseapp.com",
  projectId: "c7pl-private-75d54",
  storageBucket: "c7pl-private-75d54.firebasestorage.app",
  messagingSenderId: "55376216020",
  appId: "1:55376216020:web:54faaef445ad0a5c90a041"
});

const c7plAuth = firebase.auth();
const c7plDB = firebase.firestore();

console.log("C7PL Firebase Connected");
