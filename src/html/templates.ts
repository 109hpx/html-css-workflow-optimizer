export const TAG_SNIPPETS: Readonly<Record<string, string>> = {
  div: '<div id="$1" class="$2">$0</div>',
  img: '<img src="$1" width="$2" height="$3">',
  input: '<input type="$1" value="$2" id="$3" name="$4" onclick="$5">',
  form: '<form method="post">\n\t<input type="$1">\n\t<input type="$2">\n\t<input type="$3">\n\t<input type="reset" value="Reset">\n\t<input type="submit" value="Submit">\n</form>',
  ol: '<ol type="1,a,I">\n\t<li>$1</li>\n\t<li>$2</li>\n\t<li>$3</li>\n</ol>',
  ul: '<ul>\n\t<li>$1</li>\n\t<li>$2</li>\n\t<li>$3</li>\n</ul>',
  hr: '<hr style="border: none; border-top: 2px dashed #333;">',
  script: '<script type="text/javascript" src="$1">$0</script>',
};

export const HTML_TEMPLATE = `<!DOCTYPE html>
<html lang="pl">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link rel="stylesheet" href="styl.css">
    <title>Strona</title>
</head>
<body>
    <header>
        Nagłówek
    </header>
    <div id="lewo">
        Lewo
        <img src="" width="" height="">
    </div>
    <div id="prawo">
        Prawo
    </div>
    <footer>
        Stopka
    </footer>
</body>
</html>
`;

export const CSS_TEMPLATE = `body{
    font-family: Arial, sans-serif;
    font-size: 20px;
    font-weight: 500;
    background-color: #FFFFFF;
}

.tekst-center{
    text-align: center;
}

.split-screen{
    display: flex;
}

.naglowek{
    margin: 10px;
    padding: 5px;
}

.prawo{
    width: 50%;
    float: left;
}

.lewo{
    width: 50%;
    float: right;
}

.stopka{
    margin: 10px;
    padding: 5px;
}
`;
