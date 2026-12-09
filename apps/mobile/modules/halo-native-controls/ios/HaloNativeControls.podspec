Pod::Spec.new do |s|
  s.name           = 'HaloNativeControls'
  s.version        = '1.0.0'
  s.summary        = 'Native UIKit controls for Halo mobile.'
  s.description    = 'Halo-owned UIKit helpers for iOS navigation and sheet behavior.'
  s.author         = 'Columbus Labs'
  s.homepage       = 'https://github.com/ColumbusLabs/halo'
  s.platforms      = {
    :ios => '18.0',
  }
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }
  s.source_files = '**/*.{h,m,mm,swift}'
end
