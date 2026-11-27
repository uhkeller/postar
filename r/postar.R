# postar helper: run with `Rscript postar.R graph <outfile> [exclude-regex]`
# from the targets project directory. Writes one JSON object to <outfile>.
# Base R + targets only (no jsonlite), so it runs in any targets project.

local({
  args <- commandArgs(trailingOnly = TRUE)
  cmd <- args[1]
  outfile <- args[2]
  exclude <- if (length(args) >= 3 && nzchar(args[3])) args[3] else
    "^(renv|packrat|_targets|\\.[^/]*)/"

  # ---- minimal JSON encoder -------------------------------------------------
  json_str <- function(x) {
    x <- enc2utf8(as.character(x))
    x <- gsub("\\", "\\\\", x, fixed = TRUE)
    x <- gsub("\"", "\\\"", x, fixed = TRUE)
    x <- gsub("\n", "\\n", x, fixed = TRUE)
    x <- gsub("\r", "\\r", x, fixed = TRUE)
    x <- gsub("\t", "\\t", x, fixed = TRUE)
    x <- gsub("[\001-\037]", " ", x)
    paste0("\"", x, "\"")
  }
  to_json <- function(x) {
    if (is.null(x)) return("null")
    if (is.data.frame(x)) {
      if (nrow(x) == 0) return("[]")
      rows <- vapply(seq_len(nrow(x)), function(i) {
        to_json(lapply(as.list(x[i, , drop = FALSE]), function(v) if (is.list(v)) v[[1]] else v))
      }, "")
      return(paste0("[", paste(rows, collapse = ","), "]"))
    }
    if (is.list(x)) {
      vals <- vapply(x, to_json, "")
      if (!is.null(names(x)) && all(nzchar(names(x)))) {
        return(paste0("{", paste0(json_str(names(x)), ":", vals, collapse = ","), "}"))
      }
      return(paste0("[", paste(vals, collapse = ","), "]"))
    }
    if (length(x) == 0) return("[]")
    enc <- if (is.logical(x)) {
      ifelse(is.na(x), "null", ifelse(x, "true", "false"))
    } else if (is.numeric(x)) {
      ifelse(is.na(x) | !is.finite(x), "null", format(x, digits = 15, scientific = FALSE, trim = TRUE))
    } else {
      ifelse(is.na(x), "null", json_str(x))
    }
    if (length(x) == 1 && is.null(attr(x, "json_array"))) enc else paste0("[", paste(enc, collapse = ","), "]")
  }
  write_result <- function(x) {
    tmp <- paste0(outfile, ".tmp")
    writeLines(to_json(x), tmp, useBytes = TRUE)
    file.rename(tmp, outfile)
  }

  # ---- static parsing for jump-to-definition --------------------------------
  # Returns a data.frame of candidates: kind, value, fun, file, line, col
  scan_file <- function(f) {
    exprs <- tryCatch(parse(f, keep.source = TRUE), error = function(e) NULL)
    if (is.null(exprs)) return(NULL)
    pd <- utils::getParseData(exprs, includeText = TRUE)
    if (is.null(pd) || nrow(pd) == 0) return(NULL)
    pd <- pd[order(pd$line1, pd$col1, -pd$line2, -pd$col2), ]
    kids <- split(pd$id, pd$parent)
    row <- match(pd$id, pd$id)
    by_id <- function(id) pd[match(id, pd$id), ]
    out <- list()
    add <- function(kind, value, fun, r) {
      out[[length(out) + 1]] <<- data.frame(
        kind = kind, value = value, fun = fun, file = f,
        line = r$line1, col = r$col1, stringsAsFactors = FALSE
      )
    }
    strip <- function(s) sub("^[\"'`](.*)[\"'`]$", "\\1", s)
    # Function calls
    for (i in which(pd$token == "SYMBOL_FUNCTION_CALL")) {
      fun <- pd$text[i]
      fun_expr <- pd$parent[i]
      call_id <- by_id(fun_expr)$parent
      call <- by_id(call_id)
      ch <- by_id(kids[[as.character(call_id)]])
      ch <- ch[order(ch$line1, ch$col1), ]
      if (nrow(ch) < 3 || ch$token[2] != "'('") next
      args <- ch[-(1:2), ]
      args <- args[args$token != "')'", ]
      # First positional (or name=) argument
      first <- NULL
      j <- 1
      while (j <= nrow(args)) {
        tk <- args$token[j]
        if (tk == "SYMBOL_SUB") {
          if (args$text[j] == "name" && j + 2 <= nrow(args)) { first <- args[j + 2, ]; break }
          j <- j + 3; if (j <= nrow(args) && args$token[j] == "','") j <- j + 1; next
        }
        if (tk == "expr") { first <- args[j, ]; break }
        j <- j + 1
      }
      is_tar <- grepl("^tar_", fun)
      if (!is.null(first)) {
        txt <- first$text
        if (grepl("^[A-Za-z.][A-Za-z0-9._]*$", txt) && is_tar) {
          add("target", txt, fun, call)
        } else if (grepl("^`.*`$", txt) && is_tar) {
          add("target", strip(txt), fun, call)
        } else if (grepl("^[\"'].*[\"']$", txt)) {
          add(if (is_tar) "target" else "string", strip(txt), fun, call)
        }
      }
      # Named arguments of tar_plan() define targets too
      if (fun == "tar_plan") {
        subs <- args[args$token == "SYMBOL_SUB", ]
        for (k in seq_len(nrow(subs))) add("plan", subs$text[k], fun, subs[k, ])
      }
    }
    # Function definitions: name <- function(...)
    for (i in which(pd$token %in% c("LEFT_ASSIGN", "EQ_ASSIGN"))) {
      ch <- by_id(kids[[as.character(pd$parent[i])]])
      ch <- ch[order(ch$line1, ch$col1), ]
      if (nrow(ch) != 3) next
      lhs <- ch[1, ]; rhs <- ch[3, ]
      if (!grepl("^[A-Za-z.][A-Za-z0-9._]*$", lhs$text)) next
      rhs_kids <- by_id(kids[[as.character(rhs$id)]])
      if (nrow(rhs_kids) && any(rhs_kids$token == "FUNCTION")) {
        add("function", lhs$text, "function", lhs)
      } else {
        add("assign", lhs$text, "<-", lhs)
      }
    }
    if (length(out)) do.call(rbind, out) else NULL
  }

  find_definitions <- function(names, types) {
    files <- list.files(".", pattern = "\\.[Rr]$", recursive = TRUE, all.files = FALSE)
    files <- files[!grepl(exclude, files, perl = TRUE)]
    # Prefer the target script and conventional folders
    prio <- ifelse(files == "_targets.R", 0,
      ifelse(grepl("^(R|target_definitions)/", files), 1, 2))
    files <- files[order(prio, files)]
    cand <- do.call(rbind, lapply(files, scan_file))
    res <- data.frame(name = names, file = NA_character_, line = NA_integer_,
      col = NA_integer_, match = NA_character_, stringsAsFactors = FALSE)
    if (is.null(cand)) return(res)
    pick <- function(rows, how) {
      if (!nrow(rows)) return(NULL)
      list(file = rows$file[1], line = rows$line[1], col = rows$col[1], match = how)
    }
    tgt <- cand[cand$kind %in% c("target", "plan"), ]
    fns <- cand[cand$kind == "function", ]
    strs <- cand[cand$kind %in% c("string", "target"), ]
    for (i in seq_along(names)) {
      n <- names[i]
      hit <- if (types[i] == "function") {
        pick(fns[fns$value == n, ], "exact")
      } else if (types[i] == "object") {
        pick(cand[cand$kind == "assign" & cand$value == n, ], "exact")
      } else {
        pick(tgt[tgt$value == n, ], "exact")
      }
      if (is.null(hit) && types[i] %in% c("stem", "pattern")) {
        # Static branching (tar_map): template name is a prefix of the target name
        pre <- tgt[startsWith(n, paste0(tgt$value, "_")), ]
        if (nrow(pre)) pre <- pre[order(-nchar(pre$value)), ]
        hit <- pick(pre, "prefix")
        if (is.null(hit)) {
          # Factories called with a string naming the target (or a suffix of it)
          s <- strs[strs$value == n | endsWith(n, paste0("_", strs$value)), ]
          hit <- pick(s, "factory")
        }
      }
      if (!is.null(hit)) res[i, names(hit)] <- hit
    }
    res
  }

  # ---- commands --------------------------------------------------------------
  if (identical(cmd, "graph")) {
    result <- tryCatch({
      suppressPackageStartupMessages(library(targets))
      t0 <- Sys.time()
      net <- tar_network(targets_only = FALSE, reporter = "silent")
      # Settings offered as filters in the viewer (only those with >1 value are shown)
      settings <- c("format", "storage", "retrieval", "deployment", "cue_mode",
        "error", "iteration", "memory", "repository")
      man <- tar_manifest(fields = any_of(c("name", "command", "pattern", settings)))
      ws <- tryCatch(tar_workspaces(), error = function(e) character(0))
      v <- as.data.frame(net$vertices, stringsAsFactors = FALSE)
      e <- as.data.frame(net$edges, stringsAsFactors = FALSE)
      for (f in c("command", "pattern", settings)) {
        v[[f]] <- if (f %in% names(man)) as.character(man[[f]][match(v$name, man$name)]) else NA_character_
      }
      v$workspace <- v$name %in% ws
      defs <- find_definitions(v$name, v$type)
      v$file <- defs$file
      v$line <- defs$line
      v$col <- defs$col
      v$defmatch <- defs$match
      for (col in names(v)) if (is.factor(v[[col]])) v[[col]] <- as.character(v[[col]])
      list(
        ok = TRUE,
        nodes = v,
        edges = e,
        workspaces = structure(as.character(ws), json_array = TRUE),
        orphanWorkspaces = structure(setdiff(ws, v$name), json_array = TRUE),
        elapsed = as.numeric(difftime(Sys.time(), t0, units = "secs"))
      )
    }, error = function(e) list(ok = FALSE, error = conditionMessage(e)))
    write_result(result)
  } else {
    write_result(list(ok = FALSE, error = paste("unknown command", cmd)))
  }
})
