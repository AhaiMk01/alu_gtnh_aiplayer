// 一片地方里的全部机器、全部容器。身体一次给的有上限（world.machines 60 台、没有翻页；world.containers 100 个、每个方向 32 格），
// 超过的部分它只报个总数。这里替问的人把这片地方问全：机器多得一次给不完的那一块切小了再问，容器一页页翻。

import type { ContainerInfo, MachineInfo } from '../bridge/protocol.ts'
import { cube, eachPiece, pieces } from './reach.ts'
import type { Box3, Spot3 } from './reach.ts'
import type { ToolContext } from './types.ts'

/** 身体一次查机器最远看每个方向多少格、最多给多少台。 */
const MACHINES_RADIUS = 64
const MACHINES_LIMIT = 60
/** 查一片地方的机器最多问身体这么多次：每问一次它都要把那一块的方块实体过一遍。 */
const MACHINES_QUERIES = 200
const CONTAINERS_RADIUS = 32
const CONTAINERS_PAGE = 100

const inside = (b: Box3, p: { x: number; y: number; z: number }): boolean => p.x >= b.x1 && p.x <= b.x2 && p.y >= b.y1 && p.y <= b.y2 && p.z >= b.z1 && p.z <= b.z2
const distance = (a: Spot3, b: { x: number; y: number; z: number }): number => Math.round(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) * 10) / 10

/** center 周围每个方向 radius 格里的机器，由近到远（dist 是到 center 的距离）。unseen：问到次数上限还没要到的大约有几台，平常是 0。 */
export async function everyMachine(ctx: ToolContext, center: Spot3, radius: number): Promise<{ machines: MachineInfo[]; unseen: number }> {
  const asked = cube(center, radius)
  const found = new Map<string, MachineInfo>()
  let r = Math.min(radius, MACHINES_RADIUS)
  let centers = radius > r ? pieces(center, radius, r).centers : [center]
  let queries = 0
  let unseen = 0
  while (centers.length > 0) {
    // 切出来的块会伸到要看的那一片外面，伸出去的不算；没切的就是身体照 radius 给的，原样收
    const whole = centers.length === 1 && centers[0] === center
    const answers = await eachPiece(centers, (at) => ctx.bridge.worldMachines(at, { radius: r, limit: MACHINES_LIMIT }))
    queries += centers.length
    const crowded: Spot3[] = []
    let left = 0
    for (const [n, a] of answers.entries()) {
      const got = a.machines ?? []
      for (const m of got) if (whole || inside(asked, m)) found.set(`${m.x},${m.y},${m.z}`, whole ? m : { ...m, dist: distance(center, m) })
      if ((a.total ?? 0) > got.length) {
        crowded.push(centers[n]!)
        left += a.total! - got.length
      }
    }
    const half = Math.floor(r / 2)
    const next = half > 0 ? crowded.flatMap((at) => pieces(at, r, half).centers) : []
    if (next.length === 0 || queries + next.length > MACHINES_QUERIES) {
      unseen = left
      break
    }
    centers = next
    r = half
  }
  return { machines: [...found.values()].sort((a, b) => (a.dist ?? 0) - (b.dist ?? 0)), unseen }
}

/** center 周围每个方向 radius 格里的容器方块（只为认出它是什么：里面的东西只要一种，不是全的）。网络的存储总线读到的范围外的方块不算。 */
export async function everyContainer(ctx: ToolContext, center: Spot3, radius: number): Promise<ContainerInfo[]> {
  const asked = cube(center, radius)
  const found = new Map<string, ContainerInfo>()
  const r = Math.min(radius, CONTAINERS_RADIUS)
  const centers = radius > r ? pieces(center, radius, r).centers : [center]
  await eachPiece(centers, async (at) => {
    for (let offset = 0; ; ) {
      const res = await ctx.bridge.worldContainers(at, { radius: r, offset, limit: CONTAINERS_PAGE, kinds: 1 })
      const got = res.containers ?? []
      for (const c of got) if (!c.outOfRange && (centers.length === 1 || inside(asked, c))) found.set(`${c.x},${c.y},${c.z}`, c)
      // 老的身体一次全给（没有 offset）：这就是全部了
      if (got.length === 0 || res.offset === undefined || offset + got.length >= (res.total ?? 0)) return
      offset += got.length
    }
  })
  return [...found.values()]
}
