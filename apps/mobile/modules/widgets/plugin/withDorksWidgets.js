const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod, withEntitlementsPlist, withInfoPlist, withXcodeProject } = require("expo/config-plugins");
const plist = require("@expo/plist");

const TARGET_NAME = "DorksWidgetsExtension";
const DEFAULT_GROUP_ID = "group.build.dorks.ios";
const DEFAULT_BUNDLE_ID = "build.dorks.ios.widgets";
const DEPLOYMENT_TARGET = "16.4";
const EMBED_GROUP_NAME = "Embed Foundation Extensions";

const EXTENSION_SWIFT_FILES = [
  { from: ["Shared", "DorksWidgetModels.swift"], to: "DorksWidgetModels.swift" },
  { from: ["Extension", "DorksWidgetsBundle.swift"], to: "DorksWidgetsBundle.swift" },
  { from: ["Extension", "DorksSessionsWidget.swift"], to: "DorksSessionsWidget.swift" },
  { from: ["Extension", "DorksUsageWidget.swift"], to: "DorksUsageWidget.swift" },
  { from: ["Extension", "DorksSessionLiveActivity.swift"], to: "DorksSessionLiveActivity.swift" },
];

function getBuildPhaseObject(xcodeProject, buildPhaseType, targetUuid, comment) {
  const objects = xcodeProject.hash.project.objects;
  const section = objects[buildPhaseType];
  const target = xcodeProject.pbxNativeTargetSection()[targetUuid];
  if (!section || !target?.buildPhases) return null;
  const phase = target.buildPhases.find((p) => (!comment || p.comment === comment) && section[p.value]);
  return phase ? section[phase.value] : null;
}

function addWidgetConfigurationList(xcodeProject, { targetName, bundleIdentifier, deploymentTarget, appleTeamId, marketingVersion, currentProjectVersion }) {
  const existingUuid = xcodeProject.pbxTargetByName(targetName)?.buildConfigurationList;
  if (existingUuid) {
    return { uuid: existingUuid, xcConfigurationList: xcodeProject.pbxXCConfigurationList()[existingUuid] };
  }

  const baseSettings = {
    APPLICATION_EXTENSION_API_ONLY: '"YES"',
    CODE_SIGN_ENTITLEMENTS: `"${targetName}/${targetName}.entitlements"`,
    CURRENT_PROJECT_VERSION: `"${currentProjectVersion}"`,
    ENABLE_DEBUG_DYLIB: '"NO"',
    ENABLE_PREVIEWS: '"NO"',
    GENERATE_INFOPLIST_FILE: '"YES"',
    INFOPLIST_FILE: `${targetName}/Info.plist`,
    INFOPLIST_KEY_CFBundleDisplayName: '"Dorks"',
    INFOPLIST_KEY_NSHumanReadableCopyright: '""',
    IPHONEOS_DEPLOYMENT_TARGET: `"${deploymentTarget}"`,
    LD_RUNPATH_SEARCH_PATHS: '"$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks"',
    MARKETING_VERSION: `"${marketingVersion}"`,
    PRODUCT_BUNDLE_IDENTIFIER: `"${bundleIdentifier}"`,
    PRODUCT_NAME: '"$(TARGET_NAME)"',
    SKIP_INSTALL: '"YES"',
    SWIFT_EMIT_LOC_STRINGS: '"YES"',
    SWIFT_VERSION: '"5.9"',
    TARGETED_DEVICE_FAMILY: '"1"',
    ...(appleTeamId ? { DEVELOPMENT_TEAM: appleTeamId } : {}),
  };

  return xcodeProject.addXCConfigurationList(
    [
      { name: "Debug", isa: "XCBuildConfiguration", buildSettings: { ...baseSettings, SWIFT_OPTIMIZATION_LEVEL: '"-Onone"' } },
      { name: "Release", isa: "XCBuildConfiguration", buildSettings: { ...baseSettings, SWIFT_OPTIMIZATION_LEVEL: '"-O"' } },
    ],
    "Release",
    `Build configuration list for PBXNativeTarget "${targetName}"`,
  );
}

function addWidgetProductFile(xcodeProject, targetName) {
  const basename = `${targetName}.appex`;
  const settings = { ATTRIBUTES: ["RemoveHeadersOnCopy"] };
  const fileRefs = xcodeProject.pbxFileReferenceSection();
  const existingRef = Object.keys(fileRefs).find((key) => {
    const ref = fileRefs[key];
    if (!ref || typeof ref === "string") return false;
    return ref.path === basename || ref.path === `"${basename}"` || ref.name === basename || ref.name === `"${basename}"`;
  });
  if (existingRef) {
    const buildFiles = xcodeProject.pbxBuildFileSection();
    const uuid = Object.keys(buildFiles).find((key) => buildFiles[key]?.fileRef === existingRef) ?? xcodeProject.generateUuid();
    return { uuid, fileRef: existingRef, sourceTree: "BUILT_PRODUCTS_DIR", target: targetName, basename, group: EMBED_GROUP_NAME, settings };
  }
  return xcodeProject.addProductFile(targetName, {
    basename,
    group: EMBED_GROUP_NAME,
    explicitFileType: "wrapper.app-extension",
    settings,
    includeInIndex: 0,
    path: basename,
    sourceTree: "BUILT_PRODUCTS_DIR",
  });
}

function addWidgetTarget(xcodeProject, { targetName, bundleIdentifier, deploymentTarget, appleTeamId, marketingVersion, currentProjectVersion, swiftFiles, groupFiles }) {
  const xCConfigurationList = addWidgetConfigurationList(xcodeProject, {
    targetName,
    bundleIdentifier,
    deploymentTarget,
    appleTeamId,
    marketingVersion,
    currentProjectVersion,
  });
  const productFile = addWidgetProductFile(xcodeProject, targetName);

  const existingTargetUuid = xcodeProject.findTargetKey(targetName);
  const target = existingTargetUuid
    ? { uuid: existingTargetUuid, pbxNativeTarget: xcodeProject.pbxNativeTargetSection()[existingTargetUuid] }
    : {
        uuid: xcodeProject.generateUuid(),
        pbxNativeTarget: {
          isa: "PBXNativeTarget",
          name: targetName,
          productName: targetName,
          productReference: productFile.fileRef,
          productType: '"com.apple.product-type.app-extension"',
          buildConfigurationList: xCConfigurationList.uuid,
          buildPhases: [],
          buildRules: [],
          dependencies: [],
        },
      };

  if (!existingTargetUuid) {
    xcodeProject.addToPbxNativeTargetSection(target);
  }

  const project = xcodeProject.pbxProjectSection()[xcodeProject.getFirstProject().uuid];
  if (!project.targets.some((t) => t.value === target.uuid)) {
    xcodeProject.addToPbxProjectSection(target);
  }
  project.attributes.TargetAttributes ??= {};
  project.attributes.TargetAttributes[target.uuid] = { LastSwiftMigration: 1250 };

  const objects = xcodeProject.hash.project.objects;
  objects.PBXTargetDependency ??= {};
  objects.PBXContainerItemProxy ??= {};
  const mainTargetUuid = xcodeProject.getFirstTarget().uuid;
  const mainTarget = xcodeProject.pbxNativeTargetSection()[mainTargetUuid];
  mainTarget.dependencies ??= [];
  if (!mainTarget.dependencies.some((d) => objects.PBXTargetDependency[d.value]?.target === target.uuid)) {
    xcodeProject.addTargetDependency(mainTargetUuid, [target.uuid]);
  }

  // Sources build phase
  if (!getBuildPhaseObject(xcodeProject, "PBXSourcesBuildPhase", target.uuid)) {
    xcodeProject.addBuildPhase(swiftFiles, "PBXSourcesBuildPhase", "Sources", target.uuid, "app_extension", '""');
  }

  // Frameworks build phase (Swift autolinking resolves WidgetKit, SwiftUI and ActivityKit)
  if (!getBuildPhaseObject(xcodeProject, "PBXFrameworksBuildPhase", target.uuid)) {
    xcodeProject.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid, "app_extension", '""');
  }

  // Embed Foundation Extensions copy phase on the main app target
  if (!getBuildPhaseObject(xcodeProject, "PBXCopyFilesBuildPhase", mainTargetUuid, EMBED_GROUP_NAME)) {
    xcodeProject.addBuildPhase([], "PBXCopyFilesBuildPhase", EMBED_GROUP_NAME, mainTargetUuid, "app_extension", '""');
  }
  const embedPhase = getBuildPhaseObject(xcodeProject, "PBXCopyFilesBuildPhase", mainTargetUuid, EMBED_GROUP_NAME);
  if (embedPhase && !embedPhase.files.some((f) => f.value === productFile.uuid)) {
    embedPhase.files.push({ value: productFile.uuid, comment: `${productFile.basename} in ${productFile.group}` });
  }
  if (!xcodeProject.pbxBuildFileSection()[productFile.uuid]) {
    xcodeProject.addToPbxBuildFileSection(productFile);
  }

  // PBXGroup for the extension folder
  if (!xcodeProject.pbxGroupByName(targetName)) {
    const { uuid: groupUuid } = xcodeProject.addPbxGroup(groupFiles, targetName, targetName);
    const groups = objects.PBXGroup;
    if (groupUuid) {
      for (const key of Object.keys(groups)) {
        if (groups[key].name === undefined && groups[key].path === undefined) {
          xcodeProject.addToPbxGroup(groupUuid, key);
        }
      }
    }
  }
}

function withEasExtensionConfig(config, { targetName, bundleIdentifier, groupIdentifier }) {
  const eas = config.extra?.eas ?? {};
  const build = eas.build ?? {};
  const experimental = build.experimental ?? {};
  const ios = experimental.ios ?? {};
  const existing = ios.appExtensions ?? [];
  const nextExtensions = [
    ...existing.filter((ext) => ext.targetName !== targetName),
    {
      targetName,
      bundleIdentifier,
      entitlements: { "com.apple.security.application-groups": [groupIdentifier] },
    },
  ];
  return {
    ...config,
    extra: {
      ...config.extra,
      eas: { ...eas, build: { ...build, experimental: { ...experimental, ios: { ...ios, appExtensions: nextExtensions } } } },
    },
  };
}

function writeExtensionFiles(platformProjectRoot, { targetName, groupIdentifier }) {
  const targetDir = path.join(platformProjectRoot, targetName);
  const moduleIosDir = path.resolve(__dirname, "..", "ios");
  fs.mkdirSync(targetDir, { recursive: true });

  for (const file of EXTENSION_SWIFT_FILES) {
    fs.copyFileSync(path.join(moduleIosDir, ...file.from), path.join(targetDir, file.to));
  }

  const infoPlist = {
    CFBundleDevelopmentRegion: "$(DEVELOPMENT_LANGUAGE)",
    CFBundleDisplayName: "Dorks",
    CFBundleExecutable: "$(EXECUTABLE_NAME)",
    CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleName: "$(PRODUCT_NAME)",
    CFBundlePackageType: "$(PRODUCT_BUNDLE_PACKAGE_TYPE)",
    CFBundleShortVersionString: "$(MARKETING_VERSION)",
    CFBundleVersion: "$(CURRENT_PROJECT_VERSION)",
    NSExtension: {
      NSExtensionPointIdentifier: "com.apple.widgetkit-extension",
    },
  };
  fs.writeFileSync(path.join(targetDir, "Info.plist"), plist.default.build(infoPlist));

  const entitlements = { "com.apple.security.application-groups": [groupIdentifier] };
  fs.writeFileSync(path.join(targetDir, `${targetName}.entitlements`), plist.default.build(entitlements));
}

/**
 * Adds a pure SwiftUI WidgetKit + ActivityKit extension target (`DorksWidgetsExtension`) with zero CocoaPods/JS runtime overhead,
 * configures App Groups and `NSSupportsLiveActivities`, and declares the extension for EAS Build signing.
 */
module.exports = function withDorksWidgets(config, options = {}) {
  const targetName = options.targetName ?? TARGET_NAME;
  const bundleIdentifier = options.bundleIdentifier ?? DEFAULT_BUNDLE_ID;
  const groupIdentifier = options.groupIdentifier ?? DEFAULT_GROUP_ID;
  const deploymentTarget = config.ios?.deploymentTarget ?? DEPLOYMENT_TARGET;

  config = withEasExtensionConfig(config, { targetName, bundleIdentifier, groupIdentifier });

  config = withInfoPlist(config, (cfg) => {
    cfg.modResults.NSSupportsLiveActivities = true;
    return cfg;
  });

  config = withEntitlementsPlist(config, (cfg) => {
    const groups = Array.isArray(cfg.modResults["com.apple.security.application-groups"]) ? cfg.modResults["com.apple.security.application-groups"] : [];
    if (!groups.includes(groupIdentifier)) {
      cfg.modResults["com.apple.security.application-groups"] = [...groups, groupIdentifier];
    }
    return cfg;
  });

  config = withDangerousMod(config, [
    "ios",
    async (cfg) => {
      writeExtensionFiles(cfg.modRequest.platformProjectRoot, { targetName, groupIdentifier });
      return cfg;
    },
  ]);

  return withXcodeProject(config, (cfg) => {
    const swiftFiles = EXTENSION_SWIFT_FILES.map((f) => f.to);
    const groupFiles = [...swiftFiles, "Info.plist", `${targetName}.entitlements`];
    addWidgetTarget(cfg.modResults, {
      targetName,
      bundleIdentifier,
      deploymentTarget,
      appleTeamId: cfg.ios?.appleTeamId,
      marketingVersion: cfg.version ?? "1.0.0",
      currentProjectVersion: cfg.ios?.buildNumber ?? "1",
      swiftFiles,
      groupFiles,
    });
    return cfg;
  });
};
