import { useEffect, useRef, useState } from "react";
import { newDesk, readDesk, saveDesk, withoutPaper, type Desk } from "../../services/studyDesk";
import type { StudyLaunch } from "./StudyContext";

export function useDesk() {
  const [initial] = useState(() => {
    try { return {desk:readDesk(),invalid:false}; }
    catch { return {desk:newDesk(),invalid:true}; }
  });
  const [desk, set] = useState(initial.desk);
  const [storageError, setError] = useState(initial.invalid);
  const [returning, setReturning] = useState(false);
  const latest=useRef(desk);
  latest.current=desk;
  useEffect(()=>{
    if (initial.invalid) return;
    try { saveDesk(desk); setError(false); }
    catch { setError(true); }
  }, [desk, initial]);
  function change(fn:(value:Desk)=>Desk) { set(fn); }
  function enter(launch?:StudyLaunch) {
    setReturning(false);
    if (!launch) return;
    set(old=>{
      const ids=launch.ids ?? (launch.include && !old.ids.includes(launch.include) ?
        [launch.include,...old.ids.slice(0,4)] : old.ids);
      return {...old,ids,topic:launch.topic,mode:launch.mode??"matrix",selected:[],active:undefined,scroll:[0,0]};
    });
  }
  function forget(id:string) {
    if(initial.invalid) return;
    const next=withoutPaper(latest.current,id);
    saveDesk(next);
    set(next);
  }
  return {desk,change,enter,returning,setReturning,forget,storageError};
}
