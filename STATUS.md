# Run 72 (attempt 1) — success
commit: 756d2f8e41f2f599f8cbd9a1032cfe0ebbb4821b
time: 2026-12-26 15:00 UTC
build number: 721
steps: key=success adblock=success signing=success project=success archive=success export=success upload=success testflight=success

Xcode 27.3
Build version 27C47
available: /Applications/Xcode_27.0.0.app /Applications/Xcode_27.0.app /Applications/Xcode_27.1.0.app /Applications/Xcode_27.1.app /Applications/Xcode_27.2.0.app /Applications/Xcode_27.2.app /Applications/Xcode_27.3_Release_Candidate.app /Applications/Xcode_27.3.0.app /Applications/Xcode_27.3.app /Applications/Xcode_27.app 

## adblock.log
### error lines
### tail
ConverterTool: using cached build
easylist.txt: 85594 filter rules
easyprivacy.txt: 57230 filter rules
converter convert --safari-version 16 --advanced-blocking false: 123946 WebKit rules
ad-block list written: 123946 rules, 14132 KB

## asc.log
### error lines
### tail
API key OK
Reusing saved CI certificate
Keychain ready, valid signing identities: 1
Installed provisioning profiles
Internal tester group exists
Account holder is already a tester
Build 721: not visible yet
Build 721: not visible yet
Build 721: not visible yet
Build 721: not visible yet
Build 721: VALID
BUILD 721 IS READY IN TESTFLIGHT
Deleted temporary profile
Deleted temporary profile

## archive.log
### error lines
724:43 | - (void)removeContentRuleListForIdentifier:(NSString *)identifier completionHandler:(void (^)(NSError *))completionHandler;
### tail
    /Applications/Xcode_27.3_Release_Candidate.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/appintentsnltrainingprocessor --infoplist-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/Info.plist --temp-dir-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/SocialsDetox.build/Release-iphoneos/SocialsDetox.build/ssu --bundle-id com.yali.SocialsDetox --product-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app --extracted-metadata-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/Metadata.appintents --deployment-postprocessing --metadata-file-list /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/SocialsDetox.build/Release-iphoneos/SocialsDetox.build/SocialsDetox.DependencyMetadataFileList --source-file /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/Info.plist --archive-ssu-assets
2026-12-26 14:56:48.702 appintentsnltrainingprocessor[2457:11455] Parsing options for appintentsnltrainingprocessor
2026-12-26 14:56:48.703 appintentsnltrainingprocessor[2457:11455] Starting AppIntents SSU YAML Generation
2026-12-26 14:56:48.704 appintentsnltrainingprocessor[2457:11455] No AppShortcuts found - Skipping.

Strip /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/SocialsDetox (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    /Applications/Xcode_27.3_Release_Candidate.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/strip -D /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/SocialsDetox

SetOwnerAndGroup runner:staff /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    /usr/sbin/chown -RH runner:staff /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app

SetMode u+w,go-w,a+rX /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    /bin/chmod -RH u+w,go-w,a+rX /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app

CodeSign /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    
    Signing Identity:     "***"
    Provisioning Profile: "SocialsDetox CI 51964308933"
                          (51dff3d8-dbce-4f00-93ef-c909cb2c59d7)
    
    /usr/bin/codesign --force --sign EA89C68B32945227D3BD1BC499116036D0EAE27E --keychain /Users/runner/work/_temp/ci.keychain-db --entitlements /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/SocialsDetox.build/Release-iphoneos/SocialsDetox.build/SocialsDetox.app.xcent --generate-entitlement-der --strip-disallowed-xattrs /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app

ValidateEmbeddedBinary /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/PlugIns/SocialsShare.appex (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    /Applications/Xcode_27.3_Release_Candidate.app/Contents/Developer/usr/bin/embeddedBinaryValidationUtility /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/PlugIns/SocialsShare.appex -signing-cert EA89C68B32945227D3BD1BC499116036D0EAE27E -info-plist-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/Info.plist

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
2026-12-26 14:56:52.264 xcodebuild[2471:11520] [MT] IDEDistribution: -[IDEDistributionLogging _createLoggingBundleAtPath:]: Created bundle at path "/var/folders/5n/5t77mfb93jd7q8v9s6f0dn0m0000gn/T/SocialsDetox_2026-12-26_14-56-52.259.xcdistributionlogs".
Exported SocialsDetox to: /Users/runner/work/SocialsDetox/SocialsDetox/build/export
** EXPORT SUCCEEDED **


## upload.log
### error lines
3:2026-12-26 14:58:36.837 ERROR: [ContentDelivery.Uploader.7AFAC41340] Failed to create URL for 'CDUploaderStateInfoResumeFilePath'. The file doesn’t exist. (4) The file doesn’t exist.
### tail
Running altool at path '/Applications/Xcode_27.3_Release_Candidate.app/Contents/SharedFrameworks/ContentDelivery.framework/Resources/altool'...

2026-12-26 14:58:36.837 ERROR: [ContentDelivery.Uploader.7AFAC41340] Failed to create URL for 'CDUploaderStateInfoResumeFilePath'. The file doesn’t exist. (4) The file doesn’t exist.
2026-12-26 14:58:36.840  INFO: [ContentDelivery.Uploader.7AFAC41340] 
==========================================
UPLOAD SUCCEEDED with no errors
Delivery UUID: 0765a625-a649-4715-9640-e913c092dd04
Transferred 2356062 bytes in 2.758 seconds (854.22KB/s, 6.834Mbps)
==========================================
No errors uploading archive at 'build/export/SocialsDetox.ipa'.
