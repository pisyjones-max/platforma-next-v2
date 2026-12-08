import type { CSSProperties } from 'react'

const R = 40
const HALF = 56
const S = Math.hypot(R, HALF)
const A = (Math.atan2(HALF, R) * 180) / Math.PI
const T = (x: number, y: number, z: number) => `translate3d(${x}px,${y}px,${z}px)`
const dy = (v: number) => ({ '--dy': `${v}px` }) as CSSProperties

function Box({ w, h, d, x = 0, y = 0, z = 0, c }: { w: number; h: number; d: number; x?: number; y?: number; z?: number; c: string }) {
  const face = (fw: number, fh: number, t: string) => (
    <div className={`hh-f ${c}`} style={{ width: fw, height: fh, left: -fw / 2, top: -fh / 2, transform: t }} />
  )
  return (
    <div className="hh-b" style={{ transform: T(x, y, z) }}>
      {face(w, h, `translateZ(${d / 2}px)`)}
      {face(w, h, `rotateY(180deg) translateZ(${d / 2}px)`)}
      {face(d, h, `rotateY(90deg) translateZ(${w / 2}px)`)}
      {face(d, h, `rotateY(-90deg) translateZ(${w / 2}px)`)}
      {face(w, d, `rotateX(90deg) translateZ(${h / 2}px)`)}
      {face(w, d, `rotateX(-90deg) translateZ(${h / 2}px)`)}
    </div>
  )
}

function Win({ x, y, z, ry, door }: { x: number; y: number; z: number; ry: number; door?: boolean }) {
  return <div className={door ? 'hh-door' : 'hh-win'} style={{ transform: `${T(x, y, z)} rotateY(${ry}deg)` }} />
}

export function HeroHouse() {
  return (
    <div className="hh-scene" aria-hidden="true">
      <div className="hh-house">
        {/* Фундамент */}
        <div className="hh-part" style={dy(36)}>
          <Box w={180} h={8} d={124} y={4} c="hh-found" />
          <div className="hh-ground" />
        </div>
        {/* 1 этаж */}
        <div className="hh-part" style={dy(0)}>
          <Box w={160} h={52} d={110} y={-26} c="hh-wall" />
          <Box w={166} h={5} d={116} y={-52} c="hh-slab" />
          <Win door x={0} y={-17} z={56} ry={0} />
          <Win x={-52} y={-28} z={56} ry={0} />
          <Win x={52} y={-28} z={56} ry={0} />
          <Win x={81} y={-28} z={-28} ry={90} />
          <Win x={81} y={-28} z={28} ry={90} />
          <Win x={-81} y={-28} z={-28} ry={-90} />
          <Win x={-81} y={-28} z={28} ry={-90} />
          <Win x={-40} y={-28} z={-56} ry={180} />
          <Win x={40} y={-28} z={-56} ry={180} />
        </div>
        {/* 2 этаж */}
        <div className="hh-part" style={dy(-45)}>
          <Box w={150} h={46} d={100} y={-75} c="hh-wall" />
          <Win x={-45} y={-75} z={51} ry={0} />
          <Win x={0} y={-75} z={51} ry={0} />
          <Win x={45} y={-75} z={51} ry={0} />
          <Win x={76} y={-75} z={0} ry={90} />
          <Win x={-76} y={-75} z={0} ry={-90} />
          <Win x={-35} y={-75} z={-51} ry={180} />
          <Win x={35} y={-75} z={-51} ry={180} />
        </div>
        {/* Кровля */}
        <div className="hh-part" style={dy(-100)}>
          <div className="hh-b" style={{ transform: T(0, -98, 0) }}>
            <div className="hh-f hh-slope" style={{ width: 190, height: S, left: -95, top: -S / 2, transform: `${T(0, -R / 2, HALF / 2)} rotateX(${A}deg)` }} />
            <div className="hh-f hh-slope" style={{ width: 190, height: S, left: -95, top: -S / 2, transform: `${T(0, -R / 2, -HALF / 2)} rotateX(${-A}deg)` }} />
            <div className="hh-f hh-sky" style={{ transform: `${T(0, -R / 2, HALF / 2)} rotateX(${A}deg) ${T(45, 0, 0.6)}` }} />
            <div className="hh-f hh-gable" style={{ width: HALF * 2, height: R, left: -HALF, top: -R / 2, transform: `${T(90, -R / 2, 0)} rotateY(90deg)` }} />
            <div className="hh-f hh-gable" style={{ width: HALF * 2, height: R, left: -HALF, top: -R / 2, transform: `${T(-90, -R / 2, 0)} rotateY(90deg)` }} />
            <Box w={198} h={4} d={5} y={-R} c="hh-cap" />
            <Box w={14} h={50} d={14} x={48} y={-33} z={-20} c="hh-brick" />
            <Box w={20} h={4} d={20} x={48} y={-60} z={-20} c="hh-cap" />
            <Box w={6} h={24} d={6} x={-45} y={-26} z={26} c="hh-pipe" />
            <Box w={12} h={3} d={12} x={-45} y={-39} z={26} c="hh-cap" />
            <Box w={6} h={24} d={6} x={-18} y={-26} z={26} c="hh-pipe" />
            <Box w={12} h={3} d={12} x={-18} y={-39} z={26} c="hh-cap" />
            <Box w={6} h={24} d={6} x={-62} y={-27} z={-24} c="hh-pipe" />
            <Box w={12} h={3} d={12} x={-62} y={-40} z={-24} c="hh-cap" />
          </div>
        </div>
      </div>
      <span className="hh-lab hh-lab-roof">Кровля</span>
      <span className="hh-lab hh-lab-wall">Стены</span>
      <span className="hh-lab hh-lab-base">Фундамент</span>
    </div>
  )
}
