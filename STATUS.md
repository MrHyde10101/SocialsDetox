# Run 60 (attempt 1) — success
commit: 28929e7cef82b7e5f96260054cb356d02caaa69a
time: 2026-12-11 02:51 UTC
build number: 601
steps: key=success adblock=success signing=success project=success archive=success export=success upload=success testflight=success

Xcode 27.2
Build version 27B52
available: /Applications/Xcode_27.0.0.app /Applications/Xcode_27.0.app /Applications/Xcode_27.1.0.app /Applications/Xcode_27.1.app /Applications/Xcode_27.2.0.app /Applications/Xcode_27.2.app /Applications/Xcode_27.app 

## adblock.log
### error lines
### tail
ConverterTool: using cached build
easylist.txt: 82720 filter rules
easyprivacy.txt: 57033 filter rules
converter convert --safari-version 16 --advanced-blocking false: 120918 WebKit rules
ad-block list written: 120918 rules, 13817 KB

## asc.log
### error lines
### tail
API key OK
Reusing saved CI certificate
Keychain ready, valid signing identities: 1
Installed provisioning profiles
Internal tester group exists
Account holder is already a tester
Build 601: not visible yet
Build 601: not visible yet
Build 601: not visible yet
Build 601: not visible yet
Build 601: VALID
BUILD 601 IS READY IN TESTFLIGHT
Deleted temporary profile
Deleted temporary profile

## archive.log
### error lines
899:43 | - (void)removeContentRuleListForIdentifier:(NSString *)identifier completionHandler:(void (^)(NSError *))completionHandler;
### tail
    /Applications/Xcode_27.2.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/appintentsnltrainingprocessor --infoplist-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/Info.plist --temp-dir-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/SocialsDetox.build/Release-iphoneos/SocialsDetox.build/ssu --bundle-id com.yali.SocialsDetox --product-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app --extracted-metadata-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/Metadata.appintents --deployment-postprocessing --metadata-file-list /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/SocialsDetox.build/Release-iphoneos/SocialsDetox.build/SocialsDetox.DependencyMetadataFileList --source-file /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/Info.plist --archive-ssu-assets
2026-12-11 02:47:54.099 appintentsnltrainingprocessor[3820:15398] Parsing options for appintentsnltrainingprocessor
2026-12-11 02:47:54.099 appintentsnltrainingprocessor[3820:15398] Starting AppIntents SSU YAML Generation
2026-12-11 02:47:54.100 appintentsnltrainingprocessor[3820:15398] No AppShortcuts found - Skipping.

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
    Provisioning Profile: "SocialsDetox CI 48700730425"
                          (8679e290-85bd-43af-88df-a5fbc2b5ea3e)
    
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

PruneExplicitPrecompiledModules /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/ExplicitPrecompiledModules

PruneExplicitPrecompiledModules /Users/runner/Library/Developer/Xcode/DerivedData/SDKExplicitPrecompiledModules

PruneExplicitPrecompiledModules /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/SwiftExplicitPrecompiledModules

** ARCHIVE SUCCEEDED **


## export.log
### error lines
### tail
2026-12-11 02:48:00.067 xcodebuild[3897:15735] [MT] IDEDistribution: -[IDEDistributionLogging _createLoggingBundleAtPath:]: Created bundle at path "/var/folders/5n/5t77mfb93jd7q8v9s6f0dn0m0000gn/T/SocialsDetox_2026-12-11_02-48-00.043.xcdistributionlogs".
Exported SocialsDetox to: /Users/runner/work/SocialsDetox/SocialsDetox/build/export
** EXPORT SUCCEEDED **


## upload.log
### error lines
3:2026-12-11 02:49:24.945 ERROR: [ContentDelivery.Uploader.762F035340] Failed to create URL for 'CDUploaderStateInfoResumeFilePath'. The file doesn’t exist. (4) The file doesn’t exist.
### tail
Running altool at path '/Applications/Xcode_27.2.app/Contents/SharedFrameworks/ContentDelivery.framework/Resources/altool'...

2026-12-11 02:49:24.945 ERROR: [ContentDelivery.Uploader.762F035340] Failed to create URL for 'CDUploaderStateInfoResumeFilePath'. The file doesn’t exist. (4) The file doesn’t exist.
2026-12-11 02:49:24.949  INFO: [ContentDelivery.Uploader.762F035340] 
==========================================
UPLOAD SUCCEEDED with no errors
Delivery UUID: 53540ab8-ccd3-4d7b-ae82-095c441dfcc3
Transferred 2144406 bytes in 2.548 seconds (841.50KB/s, 6.732Mbps)
==========================================
No errors uploading archive at 'build/export/SocialsDetox.ipa'.
