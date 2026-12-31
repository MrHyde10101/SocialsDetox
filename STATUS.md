# Run 83 (attempt 1) — success
commit: 63bcb2f4f010128c3d5f078c1aad98cd8d1e70fd
time: 2026-12-31 08:26 UTC
build number: 831
steps: pushtest=success healthtest=success key=success adblock=success signing=success project=success archive=success export=success upload=success testflight=success

Xcode 27.3
Build version 27C47
available: /Applications/Xcode_27.0.0.app /Applications/Xcode_27.0.app /Applications/Xcode_27.1.0.app /Applications/Xcode_27.1.app /Applications/Xcode_27.2.0.app /Applications/Xcode_27.2.app /Applications/Xcode_27.3_Release_Candidate.app /Applications/Xcode_27.3.0.app /Applications/Xcode_27.3.app /Applications/Xcode_27.app 

## pushtest.log
### error lines
1:push: 78 passed, 0 failed
### tail
push: 78 passed, 0 failed

## healthtest.log
### error lines
1:health: 25 passed, 0 failed
### tail
health: 25 passed, 0 failed

## adblock.log
### error lines
### tail
ConverterTool: using cached build
easylist.txt: 87450 filter rules
easyprivacy.txt: 57316 filter rules
converter convert --safari-version 16 --advanced-blocking false: 125875 WebKit rules
ad-block list: 125875 rules, made 2026-12-31T08:09:00Z
ad-block list written: 125875 rules, 14326 KB

## asc.log
### error lines
### tail
API key OK
Reusing saved CI certificate
Keychain ready, valid signing identities: 1
Installed provisioning profiles
Communication notifications: on
Internal tester group exists
Account holder is already a tester
Build 831: not visible yet
Build 831: not visible yet
Build 831: not visible yet
Build 831: not visible yet
Build 831: not visible yet
Build 831: not visible yet
Build 831: not visible yet
Build 831: not visible yet
Build 831: not visible yet
Build 831: not visible yet
Build 831: not visible yet
Build 831: not visible yet
Build 831: not visible yet
Build 831: not visible yet
Build 831: not visible yet
Build 831: not visible yet
Build 831: VALID
BUILD 831 IS READY IN TESTFLIGHT
Deleted temporary profile
Deleted temporary profile
Deleted temporary profile

## archive.log
### error lines
932:43 | - (void)removeContentRuleListForIdentifier:(NSString *)identifier completionHandler:(void (^)(NSError *))completionHandler;
### tail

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
    Provisioning Profile: "SocialsDetox CI 52929550092"
                          (976cde75-5772-4ef0-a3ac-4b555e1e50e3)
    
    /usr/bin/codesign --force --sign EA89C68B32945227D3BD1BC499116036D0EAE27E --keychain /Users/runner/work/_temp/ci.keychain-db --entitlements /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/SocialsDetox.build/Release-iphoneos/SocialsDetox.build/SocialsDetox.app.xcent --generate-entitlement-der --strip-disallowed-xattrs /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app

ValidateEmbeddedBinary /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/PlugIns/SocialsShare.appex (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    /Applications/Xcode_27.3_Release_Candidate.app/Contents/Developer/usr/bin/embeddedBinaryValidationUtility /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/PlugIns/SocialsShare.appex -signing-cert EA89C68B32945227D3BD1BC499116036D0EAE27E -info-plist-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/Info.plist

ValidateEmbeddedBinary /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/PlugIns/SocialsNotify.appex (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    /Applications/Xcode_27.3_Release_Candidate.app/Contents/Developer/usr/bin/embeddedBinaryValidationUtility /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/PlugIns/SocialsNotify.appex -signing-cert EA89C68B32945227D3BD1BC499116036D0EAE27E -info-plist-path /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app/Info.plist

RegisterExecutionPolicyException /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    builtin-RegisterExecutionPolicyException /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app

Validate /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    builtin-validationUtility /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app -shallow-bundle -infoplist-subpath Info.plist

Touch /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app (in target 'SocialsDetox' from project 'SocialsDetox')
    cd /Users/runner/work/SocialsDetox/SocialsDetox
    /usr/bin/touch -c /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/InstallationBuildProductsLocation/Applications/SocialsDetox.app

PruneExplicitPrecompiledModules /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/SwiftExplicitPrecompiledModules

PruneExplicitPrecompiledModules /Users/runner/Library/Developer/Xcode/DerivedData/SocialsDetox-fettradzincuoshgnamowuvdfwgj/Build/Intermediates.noindex/ArchiveIntermediates/SocialsDetox/IntermediateBuildFilesPath/ExplicitPrecompiledModules

PruneExplicitPrecompiledModules /Users/runner/Library/Developer/Xcode/DerivedData/SDKExplicitPrecompiledModules

** ARCHIVE SUCCEEDED **


## export.log
### error lines
### tail
2026-12-31 08:16:42.577 xcodebuild[4313:16646] [MT] IDEDistribution: -[IDEDistributionLogging _createLoggingBundleAtPath:]: Created bundle at path "/var/folders/5n/5t77mfb93jd7q8v9s6f0dn0m0000gn/T/SocialsDetox_2026-12-31_08-16-42.571.xcdistributionlogs".
Exported SocialsDetox to: /Users/runner/work/SocialsDetox/SocialsDetox/build/export
** EXPORT SUCCEEDED **


## upload.log
### error lines
3:2026-12-31 08:18:43.914 ERROR: [ContentDelivery.Uploader.7BAAC49380] Failed to create URL for 'CDUploaderStateInfoResumeFilePath'. The file doesn’t exist. (4) The file doesn’t exist.
### tail
Running altool at path '/Applications/Xcode_27.3_Release_Candidate.app/Contents/SharedFrameworks/ContentDelivery.framework/Resources/altool'...

2026-12-31 08:18:43.914 ERROR: [ContentDelivery.Uploader.7BAAC49380] Failed to create URL for 'CDUploaderStateInfoResumeFilePath'. The file doesn’t exist. (4) The file doesn’t exist.
2026-12-31 08:18:43.919  INFO: [ContentDelivery.Uploader.7BAAC49380] 
==========================================
UPLOAD SUCCEEDED with no errors
Delivery UUID: 9dfc5040-f9a4-46cb-b91f-6a445bf9f4d5
Transferred 2866772 bytes in 3.991 seconds (718.35KB/s, 5.747Mbps)
==========================================
No errors uploading archive at 'build/export/SocialsDetox.ipa'.
