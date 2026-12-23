; Optional C# Tree-sitter runnable query matching Unity NUnit [Test], [TestCase], [UnityTest], and [TestFixture].
; Matches `.zed/tasks.json` `[Monocle] Run Unity Test Under Cursor` (`tags: ["unity-test", "csharp-unity-test"]`).

(
  (method_declaration
    (attribute_list
      (attribute
        name: (identifier) @_attr
        (#any-of? @_attr "Test" "TestCase" "TestCaseSource" "UnityTest")))
    name: (identifier) @run)
  (#set! tag unity-test)
)

(
  (class_declaration
    (attribute_list
      (attribute
        name: (identifier) @_fixture_attr
        (#eq? @_fixture_attr "TestFixture")))
    name: (identifier) @run)
  (#set! tag unity-test)
)
