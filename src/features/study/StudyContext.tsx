import { createContext } from "react";
import type { EvidenceRef } from "../../domain/evidence";
export interface StudyLaunch { include?:string; ids?:string[]; mode?:"matrix"|"opinions"|"evolution";topic?:string }
export interface NotePiece { kind:"source"|"inference"|"personal";text:string;refs:EvidenceRef[] }
export const StudyContext = createContext<{
  compare: (launch?:StudyLaunch)=>void;
  backToStudy:boolean;
  notes?:()=>void;
  add?: (entries:NotePiece[], options?:{ draftTitle?:string })=>void;
} | null>(null);
