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
  function prepareForget(id:string) {
    const previous=latest.current;
    const next=withoutPaper(previous,id);
    try {
      if(initial.invalid) throw Error();
      saveDesk(next);
    } catch {
      throw Error("无法保存对比记录，文献尚未删除。请检查本机存储空间。");
    }
    return {commit:()=>set(next),rollback:()=>saveDesk(previous)};
  }
  return {desk,change,enter,returning,setReturning,prepareForget,storageError};
}
