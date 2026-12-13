function pokaz() {
    var info = document.getElementById('info');
    var x = Math.random() * 10;
    var n = parseInt('5');
    console.log(x, n);
    document.getElementsByClassName('pudelko')[0].style.color = 'blue';
    document.querySelector('#info').innerText = 'ok';
    var a = document.getElementById('imie');
    var b = document.getElementById('wiek');
    alert(Number(a.value) + Number(b.value));
    info.innerHTML = 'tekst';
    info.addEventListener('click', pokaz);
    info.onclick = pokaz;
}
