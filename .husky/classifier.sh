load_classifier() {
  case "$(git ls-tree "$1" -- build/doc-only.sh 2>/dev/null)" in
    "100644 blob "* | "100755 blob "*) ;;
    *) return 1 ;;
  esac
  classifier=$(git show "$1:build/doc-only.sh" 2>/dev/null) && [ -n "$classifier" ]
}
