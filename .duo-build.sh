#!/bin/zsh
# Interactive iOS internal build so EAS can add newly registered devices (the iPhone Duo) to the ad hoc profile.
cd /Users/steve/Projects/builder/desktop-wt-duo-build/apps/mobile || exit 1
export T3CODE_EAS_OWNER=steve8708
export T3CODE_EAS_PROJECT_ID=bb21249f-c5d2-4009-a764-d41b88b947dc
export T3CODE_IOS_PERSONAL_TEAM=1
export T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID=com.agentnative.mobile.workspace
eas build -p ios --profile agent-native-install --no-wait 2>&1 | tee /Users/steve/Projects/builder/desktop-wt-duo-build/.duo-build.log
