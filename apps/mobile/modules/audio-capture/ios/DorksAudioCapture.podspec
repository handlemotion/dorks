Pod::Spec.new do |s|
  s.name           = 'DorksAudioCapture'
  s.version        = '1.0.0'
  s.summary        = 'Streams 16kHz mono Int16 PCM microphone audio for live Gemini dictation.'
  s.license        = 'UNLICENSED'
  s.author         = 'Dorks'
  s.homepage       = 'https://dorks.build'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
