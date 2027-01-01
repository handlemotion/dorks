Pod::Spec.new do |s|
  s.name           = 'DorksWidgets'
  s.version        = '1.0.0'
  s.summary        = 'Syncs recent Dorks sessions to the iOS Home Screen widget and ActivityKit Live Activities.'
  s.license        = 'UNLICENSED'
  s.author         = 'Dorks'
  s.homepage       = 'https://dorks.build'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = 'DorksWidgetsModule.swift', 'Shared/**/*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
