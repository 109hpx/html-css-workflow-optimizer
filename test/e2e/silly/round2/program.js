function pokaz() {
    var info = docment.getElementById('info');
    var x = Math.Random() * 10;
    var n = parseint('5');
    consol.log(x, n);
    document.getElementsByClassName('.pudelko')[0].style.color = 'blue';
    document.querySelector('info').innerText = 'ok';
    var a = document.getElementById('imie');
    var b = document.getElementById('wiek');
    alert(a.value + b.value);
    info.value = 'tekst';
    info.addeventlistener('click', pokaz);
    info.onClick = pokaz;
}
