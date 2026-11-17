export namespace Id {
  export type Part = string | number;

  export const hash = (...parts: Part[]): number =>
    Number(
      BigInt(
        `0x${new Bun.CryptoHasher("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 14)}`,
      ) >> 3n,
    );
}
