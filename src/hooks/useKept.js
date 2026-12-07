import { useEffect, useReducer, useState } from "react";
import { S } from "../engine/state.js";
import { Session } from "../engine/rec/session.js";
import { useBus } from "./useBus.js";

/* Kept takes of the song on screen: { list, err, loading }. Reloads when a
   take is kept or removed for this song; `loading` holds until the list in
   hand is the current one. The timeline and the Record panel both read it. */
export function useKept() {
  const name = S.mode === "song" && S.song ? S.song.name : null;
  const [st, setSt] = useState({ name: null, n: -1, list: [], err: "" });
  const [n, reload] = useReducer((x) => x + 1, 0);
  useBus("keptChanged", (d) => { if (d.songName === name) reload(); });
  useEffect(() => {
    if (name === null) return;
    let live = true;
    Session.keptList().then(
      (list) => live && setSt({ name, n, list, err: "" }),
      (e) => live && setSt({ name, n, list: [], err: e.message }));
    return () => { live = false; };
  }, [name, n]);
  if (st.name !== name) return { list: [], err: "", loading: name !== null };
  return { list: st.list, err: st.err, loading: st.n !== n };
}
