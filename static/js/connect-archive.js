// App.connectArchive: what the chats on the user's own computers need to be
// settled, selected and deleted together with the chats at consens. Each
// computer answers for its own chats, one request a chat; for whoever asks
// (chat-select.js, chat-archive.js, firebase.js) they are chats like any other.
//
//   split(ids)         {here, there}: chats at consens, chats on a computer
//   send(action, ids)  "archive" | "unarchive" | "delete", for chats on a
//                      computer; resolves with {done, missing, failed} as Sets
//   can(id)            whether this chat can be settled where it lives
//   why(ids)           a sentence on why these stayed as they were, or ""
//   load(show)         the archives; show(chats) for each computer as it
//                      answers. Return false to stop. Resolves with the names
//                      of the computers that did not answer.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const place = id => App.connect?.chat?.(id) || null;
  const split = ids => ({ here: ids.filter(id => !place(id)), there: ids.filter(id => place(id)) });
  const can = id => !place(id) || App.connect.knows(id);

  function why(ids) {
    const { connect } = App;
    const stuck = ids.filter(id => place(id) && (connect.devices().find(item => item.id === place(id).device)?.online !== true || !connect.knows(id)));
    if (!stuck.length) return "";
    const computer = connect.chatComputer(stuck[0]);
    const away = connect.devices().find(item => item.id === place(stuck[0]).device)?.online !== true;
    return away ? App.t("{computer} isn’t reachable, so its chats stayed as they were.", { computer })
      : App.t("The consens app on {computer} needs an update for that. Its chats stayed as they were.", { computer });
  }

  const send = (action, ids) => App.connectArchiveWork.send(action, ids, window.auth?.currentUser, App.authState?.generation);
  const load = show => App.connect?.allowed().length
    ? App.connectArchiveWork.load(show, window.auth?.currentUser, App.authState?.generation) : Promise.resolve([]);

  App.connectArchive = Object.freeze({ split, send, can, why, load });
})();
