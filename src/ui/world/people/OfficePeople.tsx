import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import type { PerspectiveCamera } from "three";
import type { Look } from "../look.ts";
import { STAFF, type Member } from "./staff.ts";

/** The office's people, drawn: put in the office's scene once, whoever is in it (staff.ts). */
export function OfficePeople() {
  const { gl, scene, camera, invalidate } = useThree();
  useEffect(() => STAFF.open(gl, scene, camera as PerspectiveCamera, () => invalidate()), [gl, scene, camera, invalidate]);
  return null;
}

/** Somebody with this look among the office's people, for as long as whoever calls this is there; null until they are. */
export function useMember(id: string, look: Look) {
  const member = useRef<Member | null>(null);
  useEffect(() => {
    const m = member.current = STAFF.join(id, look);
    return () => { STAFF.leave(m); member.current = null; };
  }, [id, look]);
  return member;
}
