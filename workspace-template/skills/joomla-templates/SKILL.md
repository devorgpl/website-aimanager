---
name: joomla-templates
description: Reference for Joomla 4/5/6 template work on this site — template style settings vs CSS, child templates, overrides (components, modules, plugins, layouts, alternative layouts), module positions and chrome, the Web Asset Manager, language string overrides, and why changes sometimes do not show (caching). Read it before any look-and-feel, layout or template PHP change.
---

# Joomla templates: reference

The workflow and rules in `/work/SKILL.md` always apply. This file is background knowledge for template work.
Paths below are relative to `site/`. `<t>` is the active template (`just template-info`).

## 1. Choose the lightest tool that does the job

Go down this list and stop at the first one that can do the change:

1. **Template style setting** (no code). Logo, site title and description, brand on/off, colour scheme, fonts, fluid or static layout, sticky header, back-to-top button and similar are usually *settings* of the template style, stored in the database.
   - `just template-styles` lists styles. The one marked `default` is used on pages without an explicit style.
   - `just template-style-get <id>` shows the current params. **Use only the param names you see there.** Allowed values are in the `<config>` section of `templates/<t>/templateDetails.xml` (and the parent's, for a child template).
   - Write `{"params": {"<name>": "<value>"}}` to `tmp/style.json`, then run `just template-style-update <id> tmp/style.json`. Only the given params change; the rest are kept. Snapshots make it undoable (`just rollback <sha>` or `just content-restore`).
   - Media params (for example `logoFile`) need the path of an image that already exists on the site, relative to the Joomla root (`images/...`). Check it with `ls site/images/...`.
2. **CSS in `user.css`** (`media/templates/site/<t>/css/user.css`). Cassiopeia and its child templates load `css/user.css` and `js/user.js` automatically when they exist. Prefer overriding Cassiopeia's CSS variables (`--cassiopeia-color-primary`, `--cassiopeia-color-link`, `--cassiopeia-color-hover`, …; check the names in the template's `css/template.css`) over long selector chains.
3. **Language string override** for UI text that is not content ("Read more …", "Search", form labels):
   - Find the key: `grep -rn "Read more" site/language/<lang>/` (Joomla 4+ files have no language prefix, e.g. `language/en-GB/com_content.ini`).
   - Add `KEY="New text"` to `language/overrides/<lang>.override.ini` (create the file if missing), then lint, commit and deploy. It needs no PHP.
4. **Layout override** for markup changes (section 3).
5. **The template's own files** (`index.php`, `templateDetails.xml`, `joomla.asset.json`). Last resort. Small, surgical edits.

## 2. Child templates

- Since Joomla 4.1 a template can have a parent. A child's `templates/<t>/templateDetails.xml` contains `<parent>cassiopeia</parent>`. A child holds only the files it changes; everything else comes from the parent.
- **If the active template is a child, edit only the child.** Never edit the parent (for example `templates/cassiopeia` or `media/templates/site/cassiopeia`): Joomla updates overwrite it.
- **If the active template is Cassiopeia itself**, your changes to its files will be lost on the next Joomla update. `user.css`, `user.js` and `html/` overrides survive updates; editing `index.php`, `template.css` or other core template files does not. In that case tell the user and suggest that an administrator creates a child template (*System → Site Templates → Cassiopeia Details and Files → Create Child Template*) and makes its style the default. A child template must be created in the backend; you cannot create one with files alone.
- A child's media lives in `media/templates/site/<child>/`. A file there with the same path as in the parent (for example `css/user.css` or `images/logo.svg`) replaces the parent's file.

## 3. Overrides

Create them with `just override-create`; it copies the right original (the parent's override if there is one, otherwise the core layout), commits and deploys the unchanged copy. Then edit, lint, commit and deploy as usual.

| What | Source in core | Override path | Recipe argument |
|---|---|---|---|
| Component view | `components/com_content/tmpl/article/default.php` | `templates/<t>/html/com_content/article/default.php` | `com_content/article/default` |
| Module | `modules/mod_menu/tmpl/default.php` | `templates/<t>/html/mod_menu/default.php` | `mod_menu/default` |
| Plugin | `plugins/content/vote/tmpl/rating.php` | `templates/<t>/html/plg_content_vote/rating.php` | `plg_content_vote/rating` |
| JLayout | `layouts/joomla/content/info_block.php` | `templates/<t>/html/layouts/joomla/content/info_block.php` | `layouts/joomla/content/info_block` |

- Without a view or layout, the recipe lists what exists: `just override-create com_content`, `just override-create layouts/joomla/content`.
- Sub-layouts belong to their layout: `default_links.php` is loaded by `default.php` and is copied with it.
- Joomla's articles are rendered by many layouts. For the article page use `com_content/article`; for category blog and list pages use `com_content/category` (`blog`, `blog_item`, `default`); for the front page `com_content/featured`. Article info (author, date, hits) comes from `layouts/joomla/content/info_block` and its sub-layouts.
- Keep the override as close to the original as possible: change markup, keep the PHP logic and the escaping (`$this->escape()`, `htmlspecialchars`). Never echo raw user input.
- To see what an override changes compared to the original: `git diff <copy commit> -- site/templates/<t>/html/...`. After a Joomla update the original may have changed. Compare the core file with the override's copy commit and tell the user if an override looks outdated; do not "update" it unasked.
- To remove an override, delete it and deploy with `DEPLOY_DELETE=1 just deploy` (only when asked), or `just rollback <copy commit>` if nothing else changed it since.

### Alternative layouts

An override with a **new** file name (for example `templates/<t>/html/mod_custom/card.php`, copied from `default.php`) does not replace anything. It becomes an option in the module's *Advanced → Layout* field (or a menu item's or article's *Layout* field). Use this when only some modules or pages should look different.
- Assigning it means changing the module's `layout` param to `<t>:card` (default is `_:default`). Check the module with `just module-get <id>` first. A params change replaces the module's whole params object, so send **all** existing params with only `layout` changed. If you are unsure, ask an administrator to pick the layout in the backend instead.

## 4. Module positions and chrome

- Positions are declared in `templates/<t>/templateDetails.xml` (`<positions>`) and rendered in `index.php` with `<jdoc:include type="modules" name="..." style="..." />`.
- Cassiopeia's positions include `topbar`, `below-top`, `menu`, `search`, `banner`, `top-a`, `top-b`, `main-top`, `main-bottom`, `breadcrumbs`, `sidebar-left`, `sidebar-right`, `bottom-a`, `bottom-b`, `footer`, `debug`. Read the XML for the real list; a child template may add more.
- `just modules-list` shows which module is in which position.
- To see positions on the live page, screenshot `/?tp=1`. This works only when *Preview Module Positions* is enabled in the Templates options. If the page looks normal, it is disabled; do not keep trying, ask an administrator.
- **Module chrome** is the wrapper around a module (`card`, `noCard`, `none`, …), chosen per module (*Advanced → Module Style*) or per position in `index.php`. Custom chrome goes in `templates/<t>/html/layouts/chromes/<name>.php`.

## 5. CSS and JS: the Web Asset Manager

- Joomla 4+ registers assets in `templates/<t>/joomla.asset.json` and uses them in `index.php` with `$wa = $this->getWebAssetManager(); $wa->useStyle('name')`. Do not add `<link>`/`<script>` tags by hand to `index.php`.
- For a new stylesheet or script, prefer putting the code in `user.css`/`user.js`. If a separate file is really needed, register it in the template's `joomla.asset.json` (name, `uri` relative to the template's media `css/` or `js/` folder, `"version": "auto"`), then `useStyle`/`useScript` it in `index.php`.
- Inline additions from PHP: `$wa->addInlineStyle('...')` / `$wa->addInlineScript('...')`.

## 6. "I don't see the change": caching

Check these, in order, before changing anything else:
1. **Is the file live?** Run `just check-live /media/templates/site/<t>/css/user.css "<a rule you added>"`. If the text is there, the deploy worked.
2. **Browser cache.** Assets are often cached for a long time. Ask the user to hard-refresh (Ctrl+F5 / Cmd+Shift+R), or to check in a private window.
3. **Joomla cache.** With *System → Global Configuration → Cache* or the *System – Page Cache* plugin enabled, pages may be served from cache. Do not try to change these settings or delete `cache/` folders over FTP; tell the user that an administrator can clear it (*System → Clear Cache*).
4. **A CDN or proxy** in front of the site (Cloudflare and similar) may cache too. Mention it if 1–3 do not explain it.
5. **The CSS does not win.** Your rule exists but a more specific one overrides it. Look at the rule that wins in the template CSS, and match its specificity or use the template's CSS variables. Use `!important` only as a last resort.

## 7. Showing the result

For visual changes, take a before shot before you deploy and a comparison after:
```
just screenshot-before /path            # before the change (also: mobile)
… edit, lint, commit, deploy, check-live …
just screenshot-compare /path           # posts Before | After side by side
```
Use the same path (and `mobile`, if used) for both. Do this for every page and device you want to show, at most 2–3 comparisons per request.
