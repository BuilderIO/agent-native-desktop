Pod::Spec.new do |s|
  s.name = 'AgentNativeBridge'
  s.version = '1.0.0'
  s.summary = 'Hosted app background capture and Live Activities.'
  s.description = s.summary
  s.author = 'Builder.io'
  s.homepage = 'https://github.com/BuilderIO/agent-native-desktop'
  s.platforms = { :ios => '18.0' }
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  s.frameworks = 'AVFoundation', 'ActivityKit', 'WidgetKit'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
