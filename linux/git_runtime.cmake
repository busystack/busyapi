# Build and install the exact Pub-resolved shared runtime and process helper.
find_package(Python3 REQUIRED COMPONENTS Interpreter)
set(git_project_root "${CMAKE_CURRENT_SOURCE_DIR}/..")
set(git_package_config "${git_project_root}/.dart_tool/package_config.json")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
  "${git_package_config}" "${git_project_root}/pubspec.lock"
  "${git_project_root}/packages/busyapi_core/pubspec.lock")
execute_process(
  COMMAND "${Python3_EXECUTABLE}" "${git_project_root}/tools/git_package_inputs.py"
  RESULT_VARIABLE git_identity_status
  OUTPUT_FILE "${CMAKE_CURRENT_BINARY_DIR}/git-packages.json")
if(NOT git_identity_status EQUAL 0)
  message(FATAL_ERROR "Shared Git package identity verification failed.")
endif()
execute_process(
  COMMAND "${Python3_EXECUTABLE}" "${git_project_root}/tools/package_root.py"
          busystack_git --config "${git_package_config}"
  RESULT_VARIABLE git_package_status
  OUTPUT_VARIABLE git_package_root
  OUTPUT_STRIP_TRAILING_WHITESPACE)
if(NOT git_package_status EQUAL 0)
  message(FATAL_ERROR "Run locked Flutter Pub restoration before building.")
endif()
set(BUSYSTACK_GIT_HELPER_INSTALL_DIR libexec/busyapi)
add_subdirectory("${git_package_root}/native" "${CMAKE_CURRENT_BINARY_DIR}/busystack_git")
install(FILES "${CMAKE_CURRENT_BINARY_DIR}/git-packages.json"
  DESTINATION share/busyapi COMPONENT Runtime)
install(FILES "${git_package_root}/native/vendor/git-2.56.0.tar.xz"
  DESTINATION share/licenses/busyapi-git/source COMPONENT Runtime)
