export const PLATFORM_COMPATIBILITY = {
  profile: "platform-nap-v1",
  kehto: { runtime: "0.33.0", shell: "0.40.0", services: "0.36.2" },
  napplet: { core: "0.46.0", nap: "0.45.1" },
  applesauce: {
    core: "6.2.0",
    relay: "6.2.1",
    loaders: "6.2.0",
    accounts: "6.2.0",
    signers: "6.2.2"
  },
  nostrTools: "2.24.0",
  rxjs: "7.8.2",
  tooling: { conformance: "0.33.0", conformanceCli: "0.7.8", vitePlugin: "0.19.0" }
} as const;

export type PlatformCompatibility = typeof PLATFORM_COMPATIBILITY;
