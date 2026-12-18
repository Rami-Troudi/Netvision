export interface BinaryBenchmarkData {
  length: number;
  attributes: { getPosition: { value: Float32Array; size: 2 } };
}

export function requestedBenchmarkSize(search = window.location.search): number {
  const raw = new URLSearchParams(search).get("gpuBenchmark");
  const size = Number(raw);
  return size === 100_000 || size === 500_000 || size === 1_000_000 ? size : 0;
}

export function generateTunisiaBenchmark(size: number): BinaryBenchmarkData {
  const positions = new Float32Array(size * 2);
  let seed = 0x5ca1ab1e;
  const random = () => { seed = (1664525 * seed + 1013904223) >>> 0; return seed / 0xffffffff; };
  for (let index = 0; index < size; index += 1) {
    positions[index * 2] = 7.5 + random() * 4.1;
    positions[index * 2 + 1] = 30.2 + random() * 7.3;
  }
  return { length: size, attributes: { getPosition: { value: positions, size: 2 } } };
}
