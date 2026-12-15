// Builds `host` from the flat native table `__n` every engine host installs.
// Methods and accessors sit on prototypes, as in the runtime's Godot binding.
;(function () {
  const n = globalThis.__n
  const accessor = (proto, name, get, set) =>
    Object.defineProperty(proto, name, {
      get,
      set,
      enumerable: true,
      configurable: true,
    })
  n.protoNode.addChild = n.nodeAddChild
  n.protoNode.getPose = n.nodeGetPose
  n.protoNode.getName = n.nodeGetName
  accessor(n.protoNode, 'x', n.nodeGetX, n.nodeSetX)
  accessor(n.protoNode, 'name', n.nodeGetName)
  accessor(n.protoNode, 'transform', n.nodeTransform)
  accessor(n.protoXform, 'origin', n.xformOrigin)
  accessor(n.protoXform, 'basis', n.xformBasis)
  accessor(n.protoBasis, 'x', n.basisX)
  accessor(n.protoBasis, 'y', n.basisY)
  accessor(n.protoBasis, 'z', n.basisZ)
  accessor(n.protoVec3, 'x', n.vecX)
  accessor(n.protoVec3, 'y', n.vecY)
  accessor(n.protoVec3, 'z', n.vecZ)
  globalThis.host = {
    engine: n.engine,
    args: n.args,
    t0: n.t0,
    footprintBase: n.footprintBase,
    now: n.now,
    print: n.print,
    add: n.add,
    strLen: n.strLen,
    strEcho: n.strEcho,
    makeNode: n.makeNode,
    callN: n.callN,
    footprint: n.footprint,
    gc: n.gc,
    live: n.live,
    heap: n.heap,
    evalFile: n.evalFile,
  }
})()
