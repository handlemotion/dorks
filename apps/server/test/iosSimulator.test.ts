import { describe, expect, test } from "vite-plus/test";
import { formatRuntime, parseSimctlDevices } from "../src/services/iosSimulator";

describe("iosSimulator", () => {
  test("formatRuntime parses CoreSimulator runtime identifiers", () => {
    expect(formatRuntime("com.apple.CoreSimulator.SimRuntime.iOS-27-0")).toBe("iOS 27.0");
    expect(formatRuntime("com.apple.CoreSimulator.SimRuntime.iOS-18-4-1")).toBe("iOS 18.4.1");
    expect(formatRuntime("custom-runtime")).toBe("custom-runtime");
  });

  test("parseSimctlDevices filters to available iPhones and sorts booted first", () => {
    const raw = JSON.stringify({
      devices: {
        "com.apple.CoreSimulator.SimRuntime.iOS-27-0": [
          {
            udid: "11111111-1111-1111-1111-111111111111",
            name: "iPhone 18 Pro",
            state: "Shutdown",
            isAvailable: true,
            deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro",
            lastUsedAt: "2026-12-20T10:00:00Z",
          },
          {
            udid: "22222222-2222-2222-2222-222222222222",
            name: "iPhone 18 Pro Max",
            state: "Booted",
            isAvailable: true,
            deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro-Max",
          },
          {
            udid: "33333333-3333-3333-3333-333333333333",
            name: "iPad Pro",
            state: "Booted",
            isAvailable: true,
            deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPad-Pro",
          },
          {
            udid: "44444444-4444-4444-4444-444444444444",
            name: "iPhone Unavailable",
            state: "Shutdown",
            isAvailable: false,
            deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-16",
          },
        ],
      },
    });

    const devices = parseSimctlDevices(raw);
    expect(devices).toHaveLength(2);
    expect(devices[0]).toMatchObject({
      udid: "22222222-2222-2222-2222-222222222222",
      name: "iPhone 18 Pro Max",
      state: "Booted",
      runtime: "iOS 27.0",
    });
    expect(devices[1]).toMatchObject({
      udid: "11111111-1111-1111-1111-111111111111",
      name: "iPhone 18 Pro",
      state: "Shutdown",
      runtime: "iOS 27.0",
    });
  });
});
