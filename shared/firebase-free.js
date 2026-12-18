/* C7PL Free Firebase client helpers (Firebase compat SDK v10.14.1)
 * Include firebase-app-compat.js, firebase-auth-compat.js and firebase-firestore-compat.js first.
 * This module intentionally does NOT grant owner privileges from client-controlled profile data.
 */
(function (global) {
  'use strict';
  const app = firebase.apps.length ? firebase.app() : firebase.initializeApp({
    apiKey: "AIzaSyD2QzpRJpxAzOWVa1GXyu8KUsiO5I6F4tA",
    authDomain: "c7pl-private-75d54.firebaseapp.com",
    projectId: "c7pl-private-75d54",
    storageBucket: "c7pl-private-75d54.firebasestorage.app",
    messagingSenderId: "55376216020",
    appId: "1:55376216020:web:54faaef445ad0a5c90a041"
  });
  const auth = firebase.auth(app);
  const db = firebase.firestore(app);
  const serverTimestamp = () => firebase.firestore.FieldValue.serverTimestamp();
  const userRef = uid => db.collection('users').doc(uid);
  async function registerPlayer({name,email,password,teamCode,playingRole}) {
    const cred = await auth.createUserWithEmailAndPassword(email.trim(), password);
    await userRef(cred.user.uid).set({
      uid: cred.user.uid, name: name.trim(), email: email.trim().toLowerCase(),
      teamCode, playingRole, role: 'player', status: 'ACTIVE', createdAt: serverTimestamp()
    });
    return cred.user;
  }
  async function signIn(email,password) {
    const cred = await auth.signInWithEmailAndPassword(email.trim(), password);
    const snap = await userRef(cred.user.uid).get();
    if (!snap.exists) { await auth.signOut(); throw new Error('Player profile not found. Contact the league owner.'); }
    return { user: cred.user, profile: snap.data() };
  }
  async function myProfile() {
    const u = auth.currentUser; if (!u) throw new Error('Please sign in first.');
    const s = await userRef(u.uid).get(); if (!s.exists) throw new Error('Profile missing.');
    return {id:s.id,...s.data()};
  }
  async function updateMyProfile(patch) {
    const u=auth.currentUser; if(!u) throw new Error('Please sign in first.');
    const allowed={}; if(typeof patch.name==='string') allowed.name=patch.name.trim();
    if(typeof patch.jersey==='string') allowed.jersey=patch.jersey.trim();
    await userRef(u.uid).update(allowed);
  }
  function watchGroupMessages(groupId, callback) {
    return db.collection('groupMessages').where('groupId','==',groupId)
      .orderBy('createdAt','asc').limitToLast(100)
      .onSnapshot(s=>callback(s.docs.map(d=>({id:d.id,...d.data()}))));
  }
  async function sendGroupMessage(groupId,message) {
    const u=auth.currentUser; if(!u) throw new Error('Please sign in first.');
    const p=await myProfile();
    await db.collection('groupMessages').add({groupId,playerId:u.uid,authorName:p.name,
      message:String(message).trim().slice(0,1000),createdAt:serverTimestamp()});
  }
  global.C7PLFree = {app,auth,db,serverTimestamp,registerPlayer,signIn,myProfile,updateMyProfile,watchGroupMessages,sendGroupMessage};
})(window);
