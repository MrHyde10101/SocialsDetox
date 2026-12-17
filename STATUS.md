# Run 66 (attempt 1) — success
commit: c19e13230181d0a88ad3ee435dd1b9c9185193b3
time: 2026-12-17 09:33 UTC
build number: 661
steps: key=success adblock=success signing=success project=success archive=success export=success upload=success testflight=success

Xcode 27.2
Build version 27B52
available: /Applications/Xcode_27.0.0.app /Applications/Xcode_27.0.app /Applications/Xcode_27.1.0.app /Applications/Xcode_27.1.app /Applications/Xcode_27.2.0.app /Applications/Xcode_27.2.app /Applications/Xcode_27.app 

## adblock.log
### error lines
### tail
ConverterTool: using cached build
easylist.txt: 82316 filter rules
easyprivacy.txt: 57089 filter rules
converter convert --safari-version 16 --advanced-blocking false: 120557 WebKit rules
ad-block list written: 120557 rules, 13778 KB

## asc.log
### error lines
### tail
API key OK
Reusing saved CI certificate
Keychain ready, valid signing identities: 1
Installed provisioning profiles
Internal tester group exists
Account holder is already a tester
Build 661: not visible yet
Build 661: not visible yet
Build 661: not visible yet
Build 661: VALID
BUILD 661 IS READY IN TESTFLIGHT
Deleted temporary profile
Deleted temporary profile

## archive.log
### error lines
1025:43 | - (void)removeContentRuleListForIdentifier:(NSString *)identifier completionHandler:(void (^)(NSError *))completionHandler;
### tail
    /Applications/Xcode_27.2.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/appintentsnltrainingprocessor --infoplist-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/Info.plist --temp-dir-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/SocialsDetox.build/Release-iphoneos/SocialsDetox.build/ssu --bundle-id com.yali.SocialsDetox --product-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app --extracted-metadata-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/Metadata.appintents --deployment-postprocessing --metadata-file-list /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/SocialsDetox.build/Release-iphoneos/SocialsDetox.build/SocialsDetox.DependencyMetadataFileList --source-file /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/Info.plist --archive-ssu-assets
2026-12-17 09:27:35.941 appintentsnltrainingprocessor[3016:13367] Parsing options for appintentsnltrainingprocessor
2026-12-17 09:27:35.943 appintentsnltrainingprocessor[3016:13367] Starting AppIntents SSU YAML Generation
2026-12-17 09:27:35.944 appintentsnltrainingprocessor[3016:13367] No AppShortcuts found - Skipping.

Strip /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/SocialsDetox (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    /Applications/Xcode_27.2.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/strip -D /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/SocialsDetox

SetOwnerAndGroup runner:staff /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    /usr/sbin/chown -RH runner:staff /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app

SetMode u+w,go-w,a+rX /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    /bin/chmod -RH u+w,go-w,a+rX /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app

CodeSign /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    
    Signing Identity:     "***"
    Provisioning Profile: "SocialsDetox CI 50020343841"
                          (e5208a73-9b81-4cab-a861-33baa6ec63e5)
    
    /usr/bin/codesign --force --sign EA89C68B32945227D3BD1BC499116036D0EAE27E --keychain /Users/runner/work/_temp/ci.keychain-db --entitlements /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/SocialsDetox.build/Release-iphoneos/SocialsDetox.build/SocialsDetox.app.xcent --generate-entitlement-der --strip-disallowed-xattrs /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app

ValidateEmbeddedBinary /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/PlugIns/SocialsShare.appex (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    /Applications/Xcode_27.2.app/Contents/Developer/usr/bin/embeddedBinaryValidationUtility /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/PlugIns/SocialsShare.appex -signing-cert EA89C68B32945227D3BD1BC499116036D0EAE27E -info-plist-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/Info.plist

RegisterExecutionPolicyException /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    builtin-RegisterExecutionPolicyException /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app

Validate /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    builtin-validationUtility /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app -shallow-bundle -infoplist-subpath Info.plist

Touch /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    /usr/bin/touch -c /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app

PruneExplicitPrecompiledModules /Users/runner/Library/Developer/Xcode/DerivedData/SDKExplicitPrecompiledModules

PruneExplicitPrecompiledModules /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/SwiftExplicitPrecompiledModules

PruneExplicitPrecompiledModules /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/ExplicitPrecompiledModules

** ARCHIVE SUCCEEDED **


## export.log
### error lines
### tail
2026-12-17 09:27:40.693 xcodebuild[3047:13540] [MT] IDEDistribution: -[IDEDistributionLogging _createLoggingBundleAtPath:]: Created bundle at path "/var/folders/5n/5t77mfb93jd7q8v9s6f0dn0m0000gn/T/SocialsDetox_2026-12-17_09-27-40.688.xcdistributionlogs".
Exported SocialsDetox to: /Users/runner/work/SocialsDetox/SocialsDetox/build/export
** EXPORT SUCCEEDED **


## upload.log
### error lines
3:2026-12-17 09:31:16.235 ERROR: [ContentDelivery.Uploader.7CC1059340] Failed to create URL for 'CDUploaderStateInfoResumeFilePath'. The file doesn’t exist. (4) The file doesn’t exist.
### tail
Running altool at path '/Applications/Xcode_27.2.app/Contents/SharedFrameworks/ContentDelivery.framework/Resources/altool'...

2026-12-17 09:31:16.235 ERROR: [ContentDelivery.Uploader.7CC1059340] Failed to create URL for 'CDUploaderStateInfoResumeFilePath'. The file doesn’t exist. (4) The file doesn’t exist.
2026-12-17 09:31:16.237  INFO: [ContentDelivery.Uploader.7CC1059340] 
==========================================
UPLOAD SUCCEEDED with no errors
Delivery UUID: 20d8ca40-db1b-413b-bbf0-c9d182f2dc07
Transferred 2207983 bytes in 3.730 seconds (591.89KB/s, 4.735Mbps)
==========================================
No errors uploading archive at 'build/export/SocialsDetox.ipa'.
